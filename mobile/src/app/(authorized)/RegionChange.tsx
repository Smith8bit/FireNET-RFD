import PROVINCES from '@/data/provinces.json'
import { api } from '@/lib/api'
import { apiErrorMessage } from '@/lib/apiError'
import { toast } from '@/lib/toastStore'
import FieldBox from '@/components/FieldBox'
import SaveButton from '@/components/SaveButton'
import { colors } from '@/lib/theme'
import { useAuthSession } from '@/providers/AuthProvider'
import { useFireStore } from '@/stores/fireStore'
import { Ionicons } from '@expo/vector-icons'
import { router } from 'expo-router'
import { useMemo, useState } from 'react'
import { ScrollView, Text } from 'react-native'
import { Dropdown } from 'react-native-element-dropdown'
import { SafeAreaView } from 'react-native-safe-area-context'

const dropdownStyle = { borderWidth: 0, backgroundColor: 'transparent', paddingVertical: 2 } as const

const PROVINCE_ITEM_HEIGHT = 48

// Thai text for the refusals the backend's POST /officers/me/region-change can return.
const ERRORS: Record<number, string> = {
  400: 'คุณอยู่ในจังหวัดนี้แล้ว',
  403: 'บัญชียังไม่ได้รับการยืนยัน',
  409: 'กรุณาปิดงานหรือยกเลิกจุดไฟที่รับไว้ก่อนย้ายพื้นที่',
}

/**
 * Lets an officer move themselves to a different province. The move takes effect
 * immediately (no admin approval): on success the profile and fire list reload so
 * the map, offline pack and visible fires follow the new province.
 *
 * @returns a province picker + submit button
 */
export default function RegionChange() {
  const { user, refresh } = useAuthSession()
  const [province, setProvince] = useState<string | null>(null)
  const current = user?.province_code ?? null
  const currentName = PROVINCES.find((p) => p.code === current)?.name_th
  // The current province can't be a destination, so leave it out of the picker.
  const choices = useMemo(() => PROVINCES.filter((p) => p.code !== current), [current])
  const [busy, setBusy] = useState(false)

  const submitRegion = async () => {
    if (!province) {
      toast.error('กรุณาเลือกจังหวัด')
      return
    }
    setBusy(true)
    try {
      const r = await api.post('/officers/me/region-change', { province_code: province })
      await refresh()
      useFireStore.getState().loadFires()
      toast.success(`ย้ายไปยัง ${r.data.province} แล้ว`)
      router.back()
    } catch (e: any) {
      toast.error(ERRORS[e?.response?.status] ?? apiErrorMessage(e, 'ไม่สามารถย้ายพื้นที่ได้'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SafeAreaView className="flex-1 bg-foreground" edges={['bottom']}>
      <ScrollView
        contentContainerStyle={{ padding: 24, paddingBottom: 48, gap: 16 }}
        keyboardShouldPersistTaps="handled"
      >
        <FieldBox label="จังหวัดปัจจุบัน">
          <Text style={{ fontSize: 18, color: '#1A1A1A', paddingVertical: 10 }}>{currentName ?? '—'}</Text>
        </FieldBox>
        <Ionicons name="arrow-down" size={28} color={colors.primary} style={{ alignSelf: 'center' }} />
        <FieldBox label="จังหวัดปลายทาง">
          <Dropdown
            data={choices}
            labelField="name_th"
            valueField="code"
            placeholder="เลือกจังหวัด..."
            search
            searchPlaceholder="ค้นหาจังหวัด..."
            value={province}
            // `item` typed `any` here because the dropdown library's generic item type doesn't infer from `data`/`valueField`.
            onChange={(item: any) => setProvince(item.code)}
            style={dropdownStyle}
            selectedTextStyle={{ fontSize: 18, color: '#1A1A1A' }}
            placeholderStyle={{ fontSize: 18, color: '#9ca3af' }}
            inputSearchStyle={{ fontSize: 18, borderRadius: 6 }}
            autoScroll
            maxHeight={320}
            activeColor="#ffebe5"
            itemContainerStyle={{ height: PROVINCE_ITEM_HEIGHT, justifyContent: 'center' }}
            renderItem={(item: any) => (
              <Text style={{ paddingHorizontal: 16, fontSize: 18, color: '#1A1A1A' }}>{item.name_th}</Text>
            )}
            flatListProps={{
              getItemLayout: (_, index) => ({
                length: PROVINCE_ITEM_HEIGHT,
                offset: PROVINCE_ITEM_HEIGHT * index,
                index,
              }),
            }}
          />
        </FieldBox>
        <Text className="text-sm font-head text-muted-foreground">
          การย้ายมีผลทันที ต้องไม่มีจุดไฟที่รับไว้อยู่
        </Text>
        <SaveButton label="ย้ายพื้นที่รับผิดชอบ" onPress={submitRegion} loading={busy} />
      </ScrollView>
    </SafeAreaView>
  )
}
