"""
Append-only audit log reader — superuser access only.

All security-relevant mutations across the system write to AuditLog. This endpoint
exposes that log with composable filters. Filters are additive (AND); omitting a
filter returns all records matching the remaining constraints.
"""

from datetime import datetime

from fastapi import APIRouter, Depends, Query
from sqlalchemy import case, exists, func, or_, select, text

from ..auth import current_superuser
from ..database.models import AuditLog, Region, User, UserRegion
from ..db_control.test_mode import mode_session

router = APIRouter()


@router.get("")
async def list_audit(
    actor: str | None = Query(None, description="actor username substring"),
    q: str | None = Query(None, description="actor username/name or detail substring"),
    action: str | None = None,
    entity_type: str | None = None,
    entity_id: str | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    _: User = Depends(current_superuser),
):
    """
    Return a paginated, filtered view of the audit log.

    Action filter semantics: if `action` contains a dot it is matched exactly
    (e.g. "auth.login"); otherwise it is treated as a namespace prefix so
    "auth" matches "auth.login", "auth.revoke_user", etc. This allows
    broad scans by category without exposing an arbitrary LIKE interface.

    Follows Test mode: while a drill runs this reads the drill's own audit log
    (test schema); the real log is shown again once the mode is switched off.

    Args:
        actor:       Case-insensitive substring match against the actor's email.
        q:           Case-insensitive substring match against the actor's email,
                     the actor's display name, or any top-level value in `detail`
                     (fire name, officer name, ...).
        action:      Exact action string if it contains ".", otherwise prefix match.
        entity_type: Exact match on entity category (e.g. "user", "fire").
        entity_id:   Exact match on the affected entity's UUID string.
        since:       Inclusive lower timestamp bound (AuditLog.at >= since).
        until:       Exclusive upper timestamp bound (AuditLog.at < until).
        limit:       Page size (1–200).
        offset:      Records to skip.
        _:           Superuser guard — value unused, dependency enforces auth.

    Returns:
        {
            "total": int,        # total matching records (before pagination)
            "limit": int,
            "offset": int,
            "items": [AuditLog dict, ...]
        }
    """
    # Actor's display name (ชื่อ), same source as /users/me: shallowest region row.
    # Live lookup, not a snapshot — deleted users show no name.
    actor_name = (
        select(UserRegion.name)
        .join(Region, Region.id == UserRegion.region_id)
        .where(UserRegion.user_id == AuditLog.actor_id)
        .order_by(func.nlevel(Region.path))
        .limit(1)
        .scalar_subquery()
    )
    stmt = select(AuditLog)
    if actor:
        stmt = stmt.where(AuditLog.actor_email.ilike(f"%{actor}%"))
    if q:
        pattern = "%" + q.replace("!", "!!").replace("%", "!%").replace("_", "!_") + "%"
        # ponytail: top-level detail values only; nested (by_satellite) and region
        # paths shown as Thai names in the UI aren't matched.
        # Coerce non-object detail (JSON null) to {} so jsonb_each_text can't raise.
        obj = case(
            (func.jsonb_typeof(AuditLog.detail) == "object", AuditLog.detail),
            else_=text("'{}'::jsonb"),
        )
        kv = func.jsonb_each_text(obj).table_valued("key", "value")
        stmt = stmt.where(
            or_(
                AuditLog.actor_email.ilike(pattern, escape="!"),
                actor_name.ilike(pattern, escape="!"),
                exists(select(1).select_from(kv).where(kv.c.value.ilike(pattern, escape="!"))),
            )
        )
    if action:
        # Dot in action string → caller wants an exact action; no dot → prefix scan.
        stmt = stmt.where(
            AuditLog.action == action
            if "." in action
            else AuditLog.action.like(f"{action}.%")
        )
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    if entity_id:
        stmt = stmt.where(AuditLog.entity_id == entity_id)
    if since:
        stmt = stmt.where(AuditLog.at >= since)
    if until:
        stmt = stmt.where(AuditLog.at < until)
    async with mode_session() as session:
        total = (
            await session.execute(select(func.count()).select_from(stmt.subquery()))
        ).scalar_one()
        rows = (
            await session.execute(
                stmt.add_columns(actor_name)
                .order_by(AuditLog.at.desc())
                .limit(limit)
                .offset(offset)
            )
        ).all()
    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [
            {
                "id": str(r.id),
                "at": r.at.isoformat(),
                "actor_id": str(r.actor_id) if r.actor_id else None,
                "actor_username": r.actor_email,
                "actor_name": name,
                "action": r.action,
                "entity_type": r.entity_type,
                "entity_id": r.entity_id,
                "detail": r.detail,
            }
            for r, name in rows
        ],
    }
