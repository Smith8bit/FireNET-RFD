import base from '@/assets/layers/base.json';
import { ensureForegroundLocation } from '@/lib/locationTask';
import { colors, shadows } from '@/lib/theme';
import { toast } from '@/lib/toastStore';
import { useAuthSession } from '@/providers/AuthProvider';
import { SATELLITES, useFireStore, type Fire } from '@/stores/fireStore';
import { formatDetectedAt } from '@/utils/format';
import { Ionicons } from '@expo/vector-icons';
import BottomSheet, { BottomSheetFlatList, type BottomSheetFlatListMethods } from '@gorhom/bottom-sheet';
import { Camera, GeoJSONSource, Layer, Map, UserLocation, type CameraRef, type StyleSpecification } from '@maplibre/maplibre-react-native';
import * as Location from 'expo-location';
import { router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

const MAP_STYLE = base as unknown as StyleSpecification

const THAILAND_CENTER: [number, number] = [100.523186, 13.736717]

// Marker fill colors by fire state, matched against in the MapLibre `circle-color` expression below.
const FIRE_COLORS = {
  resolved: '#d1d5dc',
  held: '#f97316',
  booked: '#facc15',
  free: '#ef4444',
}

/**
 * Converts store fire records into the GeoJSON feature collection MapLibre
 * needs for its `GeoJSONSource`. `held` is computed here (rather than stored
 * on `Fire`) since "held by me" is a client-local concept derived from the
 * separately-loaded `reservedFire`, not part of the fire's own server state.
 *
 * @param fires - all fires currently visible on the map
 * @param heldFireId - id of the fire the current officer has reserved and not yet resolved, or null
 * @returns a `FeatureCollection` of point features, one per fire, carrying the properties used by the circle-color/radius paint expressions
 */
function toGeoJSON(fires: Fire[], heldFireId: string | null): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: fires.map((f) => ({
      type: 'Feature',
      id: f.id,
      geometry: { type: 'Point', coordinates: [f.lng, f.lat] },
      properties: {
        id: f.id,
        name: f.name,
        status: f.status,
        booked: f.booked,
        held: f.id === heldFireId,
        time: f.detected_at,
      },
    })),
  }
}

// [value, label] pairs for the satellite dropdown; '' = all sources.
const SATELLITE_OPTIONS = [['', 'ทั้งหมด'] as const, ...SATELLITES.map((s) => [s, s] as const)]

// Fixed row height lets the bottom-sheet FlatList use `getItemLayout` for O(1) scroll-to-index instead of measuring.
const ROW_HEIGHT = 96

type FireRowProps = {
  item: Fire
  selected: boolean
  isHeld: boolean
  bookedByOther: boolean
  disabled: boolean
  online: boolean
  onFocus: (fire: Fire) => void
  onReserve: (fire: Fire) => void
}

/**
 * Single row in the fire list bottom sheet. Memoized because the list can
 * hold many fires and re-renders on every store update (e.g. location pushes).
 *
 * @param item - the fire this row represents
 * @param selected - true if this fire is the one currently focused on the map
 * @param isHeld - true if this fire is the officer's own active reservation
 * @param bookedByOther - true if another officer already holds this fire
 * @param disabled - true if the row's reserve action should be hidden entirely (offline, resolved, already holding a different fire, or booked by someone else)
 * @param online - whether the officer is online; row is dimmed and unpressable when offline
 * @param onFocus - called on row tap, to center the map on this fire
 * @param onReserve - called when the reserve arrow is tapped
 */
const FireRow = React.memo(function FireRow({
  item,
  selected,
  isHeld,
  bookedByOther,
  disabled,
  online,
  onFocus,
  onReserve,
}: FireRowProps) {
  return (
    <Pressable
      className={`flex-row items-center border-b-[0.75px] border-border px-6 ${selected ? 'bg-flame-light' : ''} ${!online ? 'opacity-50' : ''}`}
      style={{ height: ROW_HEIGHT }}
      disabled={!online}
      onPress={() => onFocus(item)}
    >
      <View className="flex-1">
        <Text className={`text-lg  font-sans-medium ${selected ? 'text-primary' : 'text-card-foreground'}`} numberOfLines={1} textBreakStrategy="simple">
          {item.name}
        </Text>
        <Text className="mt-1 text-sm font-head text-gray-500" numberOfLines={1} textBreakStrategy="simple">
          {[item.tumboon, item.aumper, item.province].filter(Boolean).join(' · ') || '-'}
        </Text>
        
        <View className='mt-1 flex-row align-middle gap-2'>
          <Text className={`text-md font-sans-semibold ${item.status ? 'text-gray-400' : isHeld ? 'text-orange-500' : bookedByOther ? 'text-amber-400' : 'text-primary'}`}>
            {item.status ? 'ดับแล้ว' : isHeld ? 'จองแล้ว' : bookedByOther ? 'ถูกจอง' : 'ว่าง'}
          </Text>
          <Text className='text-sm'>·</Text>
          <Text className="text-sm font-head text-gray-500">{formatDetectedAt(item.detected_at)}</Text>
        </View>
      </View>

      {!disabled && !isHeld && (
        <Pressable
          className='active:opacity-70 items-center justify-center '
          disabled={disabled}
          onPress={() => onReserve(item)}
        >
          <Ionicons name="arrow-forward-outline" size={32} color="#FF4000" />
        </Pressable>
      )}
    </Pressable>
  )
})

/**
 * Main map screen: shows all active fires as markers on a MapLibre map with
 * a companion draggable bottom sheet listing them, plus an online/offline
 * toggle that gates location sharing and fire reservation.
 *
 * @returns the map + fire list UI; view/reservation state is read from `useFireStore`, session/home location from `useAuthSession`
 */
export default function MapView() {
  const allFires = useFireStore((s) => s.fires)
  const satelliteFilter = useFireStore((s) => s.satelliteFilter)
  const setSatelliteFilter = useFireStore((s) => s.setSatelliteFilter)
  const selectedFireId = useFireStore((s) => s.selectedFireId)
  const loadFires = useFireStore((s) => s.loadFires)
  const selectFire = useFireStore((s) => s.selectFire)
  const reserveFire = useFireStore((s) => s.reserveFire)
  const reservedFire = useFireStore((s) => s.reservedFire)
  const loadReservedFire = useFireStore((s) => s.loadReservedFire)
  const online = useFireStore((s) => s.online)
  const setOnline = useFireStore((s) => s.setOnline)
  const { user, refresh } = useAuthSession()

  const reloadAll = useCallback(() => {
    loadFires()
    loadReservedFire()
    refresh()
  }, [loadFires, loadReservedFire, refresh])
  const [toggling, setToggling] = useState(false)
  // Horizontal offset driving the online button's tap shake.
  const shakeX = useSharedValue(0)
  const shakeStyle = useAnimatedStyle(() => ({ transform: [{ translateX: shakeX.value }] }))
  const reducedMotion = useReducedMotion()
  const [sortBy, setSortBy] = useState<'time' | 'name'>('time')
  const [sortAsc, setSortAsc] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  // Close the satellite menu when leaving this tab, so it isn't still open on return.
  useFocusEffect(useCallback(() => () => setFilterOpen(false), []))
  const bottomSheetRef = useRef<BottomSheet>(null)
  const listRef = useRef<BottomSheetFlatListMethods>(null)
  const cameraRef = useRef<CameraRef>(null)
  const { height } = useWindowDimensions()

  useEffect(() => {
    loadFires()
    loadReservedFire()
  }, [loadFires, loadReservedFire])

  useEffect(() => {
    ensureForegroundLocation().catch(() => {})
  }, [])

  // "Held" only counts while the reservation is still unresolved; once resolved it's history, not an active hold.
  const heldFireId = reservedFire != null && !reservedFire.status ? reservedFire.id : null
  const holdingUnresolved = heldFireId != null

  // Satellite filter feeds both the map and the list; the officer's own held fire always stays visible.
  const fires = useMemo(
    () =>
      satelliteFilter
        ? allFires.filter((f) => f.satellite === satelliteFilter || f.id === heldFireId)
        : allFires,
    [allFires, satelliteFilter, heldFireId],
  )

  const firesGeoJSON = useMemo(() => toGeoJSON(fires, heldFireId), [fires, heldFireId])

  const sortedFires = useMemo(() => {
    const sorted = [...fires]
    const dir = sortAsc ? 1 : -1
    if (sortBy === 'name') {
      sorted.sort((a, b) => dir * a.name.localeCompare(b.name, 'th'))
    } else {
      sorted.sort(
        (a, b) => dir * (new Date(a.detected_at).getTime() - new Date(b.detected_at).getTime()),
      )
    }
    return sorted
  }, [fires, sortBy, sortAsc])

  // Tapping the active sort key flips its direction; switching to a different key resets direction
  // to a sensible default per key (name ascending, time descending/most-recent-first).
  const changeSort = useCallback(
    (key: 'time' | 'name') => {
      if (sortBy === key) {
        setSortAsc((v) => !v)
      } else {
        setSortBy(key)
        setSortAsc(key === 'name')
      }
    },
    [sortBy],
  )
  const snapPoints = useMemo(() => ['5%', '60%', ], [])

  // Camera starts centered on the officer's home province rather than a fixed national view, falling back to a Thailand-wide view if no home is set.
  const initialViewState = useMemo(() => {
    const home = user?.home
    return {
      center: home ? ([home.lng, home.lat] as [number, number]) : THAILAND_CENTER,
      zoom: home?.zoom ?? 6,
    }
  }, [user?.home])

  const recenter = useCallback(() => {
    cameraRef.current?.flyTo({
      center: initialViewState.center,
      zoom: initialViewState.zoom,
      duration: 1000,
    })
  }, [initialViewState])

  // Going online requires location permission (background reporting depends on it, see the authorized layout);
  // going offline attaches a last-known position (best-effort, non-blocking) so the server has a final fix.
  const toggleOnline = useCallback(
    async (value: boolean) => {
      setToggling(true)
      try {
        if (value) {
          if (!(await ensureForegroundLocation())) {
            toast.error('กรุณาอนุญาตให้แอปเข้าถึงตำแหน่งที่ตั้ง')
            return
          }
          await setOnline(true)
        } else {
          let coords: { latitude: number; longitude: number } | undefined
          try {
            const last = await Location.getLastKnownPositionAsync()
            if (last) coords = { latitude: last.coords.latitude, longitude: last.coords.longitude }
          } catch {}
          await setOnline(false, coords)
        }
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'ไม่สามารถเปลี่ยนสถานะได้ กรุณาลองใหม่อีกครั้ง')
      } finally {
        setToggling(false)
      }
    },
    [setOnline],
  )

  const scrollToFire = useCallback(
    (fire: Fire) => {
      const index = sortedFires.findIndex((f) => f.id === fire.id)
      if (index >= 0) {
        listRef.current?.scrollToIndex({ index, viewPosition: 0, animated: true })
      }
    },
    [sortedFires],
  )

  // Selecting/focusing a fire is disabled while offline, matching the disabled list rows and map interactions.
  // Padding the fly-to by half the screen height keeps the marker visible above the expanded bottom sheet.
  const focusFire = useCallback(
    (fire: Fire) => {
      if (!online) return
      selectFire(fire.id)
      bottomSheetRef.current?.snapToIndex(1)
      cameraRef.current?.flyTo({
        center: [fire.lng, fire.lat],
        zoom: 14,
        padding: { bottom: height * 0.5 },
        duration: 1000,
      })
    },
    [height, selectFire, online],
  )

  // On success, navigates to Firespot immediately since reserving a fire is the entry point into that resolve/report flow.
  const reserve = useCallback(
    async (fire: Fire) => {
      try {
        await reserveFire(fire)
        router.push('/Firespot')
      } catch (e) {
        toast.error(e instanceof Error ? e.message : 'ไม่สามารถจองไฟนี้ได้ กรุณาลองใหม่อีกครั้ง')
      }
    },
    [reserveFire],
  )

  const renderFire = useCallback(
    ({ item }: { item: Fire }) => {
      const isHeld = item.id === heldFireId
      const bookedByOther = item.booked && !isHeld
      return (
        <FireRow
          item={item}
          selected={item.id === selectedFireId}
          isHeld={isHeld}
          bookedByOther={bookedByOther}
          disabled={!online || item.status || holdingUnresolved || bookedByOther}
          online={online}
          onFocus={focusFire}
          onReserve={reserve}
        />
      )
    },
    [focusFire, reserve, selectedFireId, heldFireId, holdingUnresolved, online],
  )

  const keyExtractor = useCallback((item: Fire) => item.id, [])

  const getItemLayout = useCallback(
    (_: unknown, index: number) => ({ length: ROW_HEIGHT, offset: ROW_HEIGHT * index, index }),
    [],
  )

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>

      <Map
        style={{ flex: 1 }}
        mapStyle={MAP_STYLE}
        onPress={() => selectFire(null)}
      >
        <Camera ref={cameraRef} initialViewState={initialViewState} />
        <GeoJSONSource
          id="fires"
          data={firesGeoJSON}
          // Tapping a marker both re-centers the camera on it and scrolls the list to match, keeping map and list in sync;
          // stopPropagation prevents the underlying Map's onPress (which deselects) from also firing.
          onPress={(e) => {
            const feature = e.nativeEvent.features[0]
            const fire = fires.find((f) => f.id === feature?.properties?.id)
            if (fire) {
              e.stopPropagation()
              focusFire(fire)
              scrollToFire(fire)
            }
          }}
        >
          <Layer
            type="circle"
            id="fire-circles"
            // Color encodes fire state (resolved/held-by-me/booked-by-other/free); resolved takes precedence
            // over held/booked since a resolved fire is no longer actionable regardless of who reserved it.
            paint={{
              'circle-color': [
                'case',
                ['==', ['get', 'status'], true],
                FIRE_COLORS.resolved,
                ['==', ['get', 'held'], true],
                FIRE_COLORS.held,
                ['==', ['get', 'booked'], true],
                FIRE_COLORS.booked,
                FIRE_COLORS.free,
              ],
              // Enlarges the currently-selected marker so it's visually distinguishable from the rest.
              'circle-radius': [
                'case',
                ['==', ['get', 'id'], selectedFireId ?? ''],
                10,
                6,
              ],
              'circle-stroke-color': '#ffffff',
              'circle-stroke-width': [
                'case',
                ['==', ['get', 'id'], selectedFireId ?? ''],
                2.5,
                1.5,
              ],
            }}
          />
        </GeoJSONSource>

        <UserLocation animated accuracy />
      </Map>

      <Pressable
        className="active:opacity-70 absolute z-10 bottom-4 right-4 h-16 w-16 items-center justify-center rounded-full bg-secondary"
        style={shadows.float}
        onPress={reloadAll}
      >
        <Ionicons name="refresh" size={26} color={'#FFFFFF'} />
      </Pressable>

      {/* Starts collapsed to a thin handle (index 0, 5%) so the map is the focus until a fire is picked or the user drags it open (60%). */}
      <BottomSheet
        ref={bottomSheetRef}
        index={0}
        snapPoints={snapPoints}
        enableDynamicSizing={false}
        handleStyle={{padding: 20}}
      >
        <View className="flex-row items-center justify-between px-4 pb-4 border-gray-300 border-b">
          <Text className="text-xl font-sans-semibold text-accent">รายการไฟ ({fires.length})</Text>
          <View className="flex-row items-center">
            <Text className="mr-1.5 text-sm font-head text-gray-500">เรียงตาม</Text>
            <Pressable
              className={`active:opacity-70 ml-1.5 flex-row items-center gap-0.5 rounded-xl px-2.5 py-1 ${sortBy === 'time' ? 'bg-primary' : 'bg-muted'}`}
              onPress={() => changeSort('time')}
            >
              <Text className={`text-sm font-sans-semibold ${sortBy === 'time' ? 'text-white' : 'text-gray-500'}`}>เวลา</Text>
              {sortBy === 'time' && (
                <Ionicons name={sortAsc ? 'arrow-up' : 'arrow-down'} size={12} color="#ffffff" />
              )}
            </Pressable>
            <Pressable
              className={`active:opacity-70 ml-1.5 flex-row items-center gap-0.5 rounded-xl px-2.5 py-1 ${sortBy === 'name' ? 'bg-primary' : 'bg-muted'}`}
              onPress={() => changeSort('name')}
            >
              <Text className={`text-sm font-sans-semibold ${sortBy === 'name' ? 'text-white' : 'text-gray-500'}`}>ชื่อ</Text>
              {sortBy === 'name' && (
                <Ionicons name={sortAsc ? 'arrow-up' : 'arrow-down'} size={12} color="#ffffff" />
              )}
            </Pressable>
          </View>
        </View>
        <BottomSheetFlatList
          ref={listRef}
          data={sortedFires}
          keyExtractor={keyExtractor}
          renderItem={renderFire}
          getItemLayout={getItemLayout}
          windowSize={7}
          maxToRenderPerBatch={12}
          initialNumToRender={12}
          removeClippedSubviews
          ListEmptyComponent={<Text className="py-6 text-center font-head text-gray-400">No active fires</Text>}
        />
      </BottomSheet>

      {/* Left control column, top to bottom: online toggle, satellite filter, locate. One flex column with a fixed gap,
          so spacing doesn't depend on rem math (NativeWind's native rem is 14px, so h-10 is 35px, not 40px).
          Android stacks views by elevation before render order, and the buttons carry elevation 4 (shadows.float),
          so the backdrop and this column set elevation (and zIndex for iOS) above that: while the filter menu is
          open, taps outside it hit the backdrop and close it. */}
      {filterOpen && (
        <Pressable className="absolute inset-0" style={{ zIndex: 10, elevation: 10 }} onPress={() => setFilterOpen(false)} />
      )}
      <View className="absolute left-5 top-10 items-start gap-1.5" style={{ zIndex: 20, elevation: 20 }}>
        {/* The whole pill is the toggle: green = online, grey = offline. Same size as the satellite filter button.
            A short side-to-side shake on tap confirms the press (skipped when the OS asks for reduced motion). */}
        <Animated.View style={shakeStyle}>
          <Pressable
            className={`active:opacity-70 h-10 w-32 items-center justify-center rounded-full ${online ? 'bg-green-600' : 'bg-gray-500'} ${toggling ? 'opacity-60' : ''}`}
            style={shadows.float}
            disabled={toggling}
            onPress={() => {
              if (!reducedMotion) {
                shakeX.value = withSequence(
                  withTiming(-3, { duration: 40 }),
                  withTiming(3, { duration: 60 }),
                  withTiming(-2, { duration: 60 }),
                  withTiming(2, { duration: 60 }),
                  withTiming(0, { duration: 40 }),
                )
              }
              toggleOnline(!online)
            }}
          >
            <Text className="text-sm font-sans-semibold text-white">{online ? 'ออนไลน์' : 'ออฟไลน์'}</Text>
          </Pressable>
        </Animated.View>

        {/* Satellite filter; the open menu stays in the flow (pushing locate down) because Android ignores taps on
            absolute children that hang outside their parent's bounds. */}
        <View>
          <Pressable
            className="active:opacity-70 h-10 w-32 flex-row items-center justify-center gap-1 rounded-full bg-white"
            style={shadows.float}
            onPress={() => setFilterOpen((v) => !v)}
          >
            <Text className="text-sm font-sans-semibold text-accent">{satelliteFilter || 'ทั้งหมด'}</Text>
            <Ionicons name={filterOpen ? 'chevron-up' : 'chevron-down'} size={14} color={colors.accent} />
          </Pressable>
          {filterOpen && (
            <View className="mt-2 w-32 overflow-hidden rounded-2xl bg-white py-1" style={shadows.float}>
              <Text className="px-3 pb-1 pt-1.5 text-xs font-head text-gray-500">ดาวเทียม</Text>
              {SATELLITE_OPTIONS.map(([value, label]) => (
                <Pressable
                  key={value}
                  className={`active:opacity-70 flex-row items-center justify-between gap-2 px-3 py-2.5 ${satelliteFilter === value ? 'bg-flame-light' : ''}`}
                  onPress={() => {
                    setSatelliteFilter(value)
                    setFilterOpen(false)
                  }}
                >
                  <Text className={`text-sm font-sans-semibold ${satelliteFilter === value ? 'text-primary' : 'text-card-foreground'}`}>{label}</Text>
                  {satelliteFilter === value && <Ionicons name="checkmark" size={16} color="#FF4000" />}
                </Pressable>
              ))}
            </View>
          )}
        </View>

        <Pressable
          className="active:opacity-70 h-10 w-10 items-center justify-center rounded-full bg-white"
          style={shadows.float}
          onPress={recenter}
        >
          <Ionicons name="locate" size={20} color={colors.accent} />
        </Pressable>
      </View>
    </GestureHandlerRootView>
  )
}
