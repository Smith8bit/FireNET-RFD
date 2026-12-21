"""
Self-service province change for field officers.

An officer moves their own UserRegion straight to another province; there is no
admin approval step. Every move is audited, and the user_regions NOTIFY trigger
(ws/pg_listener.py) refreshes admin officer lists live.
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...auth.authen import current_active_user
from ...database import get_async_session
from ...database.models import FieldOfficer, Region, User, UserRegion
from ...database.schemas import RegionChangeCreate, UserRole
from ...db_control.audit import audit
from ...db_control.permission import update_user_region
from ...db_control.test_mode import mode_session, test_mode_on

router = APIRouter()


async def _holds_fire(session: AsyncSession, user_id) -> bool:
    """True if the officer's row in ``session``'s schema has a fire booked."""
    fire_id = (
        await session.execute(
            select(FieldOfficer.fire_id).where(FieldOfficer.user_id == user_id)
        )
    ).scalar_one_or_none()
    return fire_id is not None


@router.post("/me/region-change")
async def change_region(
    body: RegionChangeCreate,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_async_session),
) -> dict[str, str]:
    """
    Move the calling field officer to another province immediately.

    Args:
        body:    RegionChangeCreate with `province_code` of the target province.
        user:    Authenticated field officer.
        session: Async DB session (production tables).

    Returns:
        {"province": str (Thai name)}

    Raises:
        HTTPException(400): Province code invalid, or officer already in that province.
        HTTPException(403): Officer not verified yet (moving would reroute their
                            verification to another province's admins).
        HTTPException(404): Officer has no UserRegion record.
        HTTPException(409): Officer holds a fire (real, or a drill booking while
                            Test mode is on); release or resolve it first.
    """
    if not user.is_verified:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "account not verified")
    province = (
        await session.execute(
            select(Region).where(
                Region.code == body.province_code, Region.level == "province"
            )
        )
    ).scalar_one_or_none()
    if province is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "invalid province")
    ur = (
        await session.execute(
            select(UserRegion).where(
                UserRegion.user_id == user.id,
                UserRegion.role == UserRole.FIELD_OFFICER,
            )
        )
    ).scalar_one_or_none()
    if ur is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "field officer record not found")
    if ur.region_id == province.id:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "already in this province")
    busy = await _holds_fire(session, user.id)
    if not busy and test_mode_on():
        async with mode_session() as test_session:
            busy = await _holds_fire(test_session, user.id)
    if busy:
        raise HTTPException(status.HTTP_409_CONFLICT, "release your current fire first")

    previous = await session.get(Region, ur.region_id)
    detail: dict[str, str] = {
        "province_code": province.code,
        "province_path": str(province.path),
    }
    if previous is not None:
        detail["previous_province_code"] = previous.code
        detail["previous_province_path"] = str(previous.path)
    # ponytail: no row lock; a booking landing between the check and the commit
    # still slips through. Lock the FieldOfficer row if that ever shows up.
    await update_user_region(
        session,
        user_id=user.id,
        old_region_id=ur.region_id,
        ur_obj=ur,
        region_id=province.id,
    )
    audit(
        session,
        actor=user,
        action="region_change.self",
        entity_type="user",
        entity_id=str(user.id),
        detail=detail,
    )
    await session.commit()
    return {"province": province.name_th}
