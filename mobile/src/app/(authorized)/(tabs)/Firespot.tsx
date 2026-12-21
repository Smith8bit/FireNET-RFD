import FalseReportForm from '@/components/FalseReportForm'
import ResolveEvidenceForm from '@/components/ResolveEvidenceForm'
import { useEvidenceCapture } from '@/hooks/useEvidenceCapture'
import { colors } from '@/lib/theme'
import { toast } from '@/lib/toastStore'
import { useFireStore } from '@/stores/fireStore'
import { formatDetectedAt } from '@/utils/format'
import { Ionicons } from '@expo/vector-icons'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useState } from 'react'
import {
  Alert,
  Keyboard,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native'

/**
 * Tracks the current keyboard height so evidence/false-report sheets can
 * push their bottom margin up by that amount and avoid being covered.
 * iOS uses the `will`-prefixed events (pre-empting the animation); Android
 * has no equivalent and falls back to `did`.
 *
 * @returns current keyboard height in px, or 0 when hidden
 */
function useKeyboardHeight() {
  const [height, setHeight] = useState(0)
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow'
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide'
    const show = Keyboard.addListener(showEvent, (e) => setHeight(e.endCoordinates.height))
    const hide = Keyboard.addListener(hideEvent, () => setHeight(0))
    return () => {
      show.remove()
      hide.remove()
    }
  }, [])
  return height
}

/**
 * Detail screen for the fire the current officer has reserved: shows fire
 * info, lets them navigate to it, resolve it (with evidence) or report it as
 * a false alarm, or cancel their reservation or admin appointment.
 *
 * @returns an empty-state placeholder when nothing is reserved, otherwise the fire detail + action UI
 */
export default function Firespot() {
  const reservedFire = useFireStore((s) => s.reservedFire)
  const loadReservedFire = useFireStore((s) => s.loadReservedFire)
  const resolveFire = useFireStore((s) => s.resolveFire)
  const reportFalseFire = useFireStore((s) => s.reportFalseFire)
  const cancelReservation = useFireStore((s) => s.cancelReservation)
  const online = useFireStore((s) => s.online)
  const [cancelling, setCancelling] = useState(false)

  const [formVisible, setFormVisible] = useState(false)
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [falseFormVisible, setFalseFormVisible] = useState(false)
  const [falseNote, setFalseNote] = useState('')
  const [falseSubmitting, setFalseSubmitting] = useState(false)
  const capture = useEvidenceCapture()
  const { reset: resetEvidence, photos, video } = capture
  const keyboardHeight = useKeyboardHeight()

  useEffect(() => {
    loadReservedFire()
  }, [loadReservedFire])

  // Prefers the native Google Maps navigation intent on Android (drops straight into turn-by-turn);
  // falls back to the universal Google Maps web URL on iOS or if the native scheme isn't handled.
  const navigate = useCallback(() => {
    if (!reservedFire) return
    const { lat, lng } = reservedFire
    const universal = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}&travelmode=driving`
    const url = Platform.OS === 'android' ? `google.navigation:q=${lat},${lng}` : universal
    Linking.openURL(url).catch(() =>
      Linking.openURL(universal).catch(() =>
        toast.error('ไม่พบแอปแผนที่บนอุปกรณ์นี้'),
      ),
    )
  }, [reservedFire])

  const openResolveForm = useCallback(() => {
    setNote('')
    resetEvidence()
    setFormVisible(true)
  }, [resetEvidence])

  // Enforces "at least one photo or video" client-side before hitting the API;
  // the video (if any) is appended after photos since the server expects a single flat evidence list.
  const submitResolve = useCallback(async () => {
    if (photos.length === 0 && !video) {
      toast.error('กรุณาแนบรูปถ่ายหรือวิดีโอหลักฐานอย่างน้อย 1 รายการ')
      return
    }
    setSubmitting(true)
    try {
      await resolveFire(note, video ? [...photos, video] : photos)
      setFormVisible(false)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'ไม่สามารถบันทึกการดับไฟได้ กรุณาลองใหม่อีกครั้ง')
    } finally {
      setSubmitting(false)
    }
  }, [note, photos, video, resolveFire])

  // Native confirm dialog before releasing the reservation — this is destructive (another officer can then claim the fire).
  const confirmCancel = useCallback(() => {
    Alert.alert('ยกเลิกการจอง', 'ต้องการยกเลิกการจองไฟนี้ใช่หรือไม่? ไฟจะกลับไปให้ผู้อื่นรับผิดชอบได้', [
      { text: 'ไม่ใช่', style: 'cancel' },
      {
        text: 'ยกเลิกการจอง',
        style: 'destructive',
        onPress: async () => {
          setCancelling(true)
          try {
            await cancelReservation()
          } catch (e) {
            toast.error(e instanceof Error ? e.message : 'ไม่สามารถยกเลิกการจองได้')
          } finally {
            setCancelling(false)
          }
        },
      },
    ])
  }, [cancelReservation])

  const openFalseForm = useCallback(() => {
    setFalseNote('')
    setFalseFormVisible(true)
  }, [])

  const submitFalseReport = useCallback(async () => {
    setFalseSubmitting(true)
    try {
      await reportFalseFire(falseNote)
      setFalseFormVisible(false)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'ไม่สามารถรายงานว่าไม่ใช่ไฟได้ กรุณาลองใหม่อีกครั้ง')
    } finally {
      setFalseSubmitting(false)
    }
  }, [falseNote, reportFalseFire])

  if (!reservedFire) {
    return (
      <View className="flex-1 items-center justify-center bg-background p-6">
        <StatusBar style="dark" />
        <Ionicons name="flame-outline" size={48} color={colors.gray400} />
        <Text className="mt-3 text-base font-sans-semibold text-accent">ยังไม่มีไฟที่จอง</Text>
        <Text className="mt-1 text-center text-[13px] font-head text-gray-500">กดปุ่ม "จอง" ในรายการไฟบนแผนที่เพื่อรับผิดชอบไฟ</Text>
      </View>
    )
  }

  return (
    <ScrollView className="flex-1 bg-foreground" contentContainerStyle={{ padding: 16, paddingTop: 48 }}>
      <StatusBar style="dark" />
      <View className="mb-2 flex-row items-center bg-secondary p-3 rounded-full">
        <Ionicons name="flame-outline" size={28} color={'#FFFFFF'} />
        {/* numberOfLines + simple break strategy on one-line labels: Android's default highQuality breaker can measure
            a label slightly narrower than it draws, so the last Thai word (e.g. "ไฟ" in "ไม่ใช่ไฟ") wraps onto a clipped
            second line and vanishes. */}
        <Text className="ml-2 shrink text-xl font-sans-semibold text-white" numberOfLines={1} textBreakStrategy="simple">{reservedFire.name}</Text>

        <View
          className={`ml-auto flex-row items-center gap-1 self-start rounded-full px-3 py-1.5 ${
            reservedFire.appointed ? 'bg-brand' : 'bg-white'
          }`}
        >
          <Ionicons
            name={reservedFire.appointed ? 'person-circle-outline' : 'hand-left-outline'}
            size={14}
            color={reservedFire.appointed ? '#FFFFFF' : '#6366f1'}
          />
          <Text
            className={`text-sm font-sans-semibold ${reservedFire.appointed ? 'text-white' : 'text-indigo-500'}`}
            numberOfLines={1} textBreakStrategy="simple"
          >
            {reservedFire.appointed ? 'มอบหมายโดยผู้ดูแล' : 'จอง'}
          </Text>
        </View>

      </View>

      <View className="bg-foreground p-2" >
        {reservedFire.appointed && reservedFire.appointed_by && (
          <Row label="มอบหมายโดย" value={reservedFire.appointed_by} />
        )}
        <Row label="ตรวจพบเมื่อ" value={formatDetectedAt(reservedFire.detected_at)} />
        <Row label="ประเภท" value={reservedFire.type} />
        <Row label="ตำบล" value={reservedFire.tumboon} />
        <Row label="อำเภอ" value={reservedFire.aumper} />
        <Row label="จังหวัด" value={reservedFire.province} />
        <Row label="ดาวเทียม" value={reservedFire.satellite} />
        <Row
          label="พิกัด"
          value={`${reservedFire.lat.toFixed(5)}, ${reservedFire.lng.toFixed(5)}`}
        />
      </View>

      {/* Two-row action area: resolve gets its own full-width row as the biggest target; navigate, false
          report and cancel share the row below in equal thirds. Heights are in px because NativeWind's
          native rem is 14px (h-12 would be 42px, not 48px). */}
      <Pressable
        className={`active:opacity-70 mt-4 h-[52px] flex-row items-center justify-center gap-1.5 rounded-full ${!online ? 'bg-gray-300' : 'bg-success'}`}
        disabled={!online}
        onPress={openResolveForm}
      >
        <Ionicons name="checkmark-circle-outline" size={20} color="#ffffff" />
        <Text className="text-md font-sans-semibold text-white" numberOfLines={1} textBreakStrategy="simple">ดับไฟแล้ว</Text>
      </Pressable>

      <View className="mt-2 flex-row gap-2">
        <Pressable
          className="active:opacity-70 h-[48px] flex-1 flex-row items-center justify-center gap-1.5 rounded-xl bg-blue-400"
          onPress={navigate}
        >
          <Ionicons name="navigate" size={18} color="#ffffff" />
          <Text className="text-sm font-sans-semibold text-white" numberOfLines={1} textBreakStrategy="simple">นำทาง</Text>
        </Pressable>

        <Pressable
          className={`active:opacity-70 h-[48px] flex-1 flex-row items-center justify-center gap-1.5 rounded-xl border-2 bg-foreground ${!online ? 'border-gray-200' : 'border-gray-300'}`}
          disabled={!online}
          onPress={openFalseForm}
        >
          <Ionicons name="close-circle-outline" size={18} color={online ? colors.gray500 : colors.gray300} />
          <Text className={`text-sm font-sans-semibold ${!online ? 'text-gray-300' : 'text-gray-500'}`} numberOfLines={1} textBreakStrategy="simple">ไม่ใช่ไฟ</Text>
        </Pressable>

        <Pressable
          className={`active:opacity-70 h-[48px] flex-1 flex-row items-center justify-center gap-1.5 rounded-xl ${!online ? 'bg-gray-200' : 'bg-destructive'}`}
          disabled={cancelling || !online}
          onPress={confirmCancel}
        >
          <Ionicons name="arrow-undo-outline" size={18} color="#ffffff" />
          <Text className="text-sm font-sans-semibold text-white" numberOfLines={1} textBreakStrategy="simple">{cancelling ? 'ยกเลิก…' : 'ยกเลิก'}</Text>
        </Pressable>
      </View>

      {!online && (
        <Text className="mt-3 text-center text-xs font-head text-gray-500">
          คุณอยู่ในสถานะออฟไลน์ ต้องออนไลน์ก่อนจึงจะบันทึกผลได้
        </Text>
      )}

      <ResolveEvidenceForm
        visible={formVisible}
        onClose={() => setFormVisible(false)}
        note={note}
        onNoteChange={setNote}
        submitting={submitting}
        onSubmit={submitResolve}
        keyboardHeight={keyboardHeight}
        capture={capture}
      />

      <FalseReportForm
        visible={falseFormVisible}
        onClose={() => setFalseFormVisible(false)}
        note={falseNote}
        onNoteChange={setFalseNote}
        submitting={falseSubmitting}
        onSubmit={submitFalseReport}
        keyboardHeight={keyboardHeight}
      />
    </ScrollView>
  )
}

/**
 * Label/value line in the fire info card.
 *
 * @param label - field name
 * @param value - field value; renders `'-'` when null
 */
function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <View className="flex-row  justify-between border-b border-border py-3">
      <Text className="text-md font-sans text-gray-500">{label}</Text>
      <Text className="shrink text-right text-md font-head-medium text-card-foreground">{value ?? '-'}</Text>
    </View>
  )
}
