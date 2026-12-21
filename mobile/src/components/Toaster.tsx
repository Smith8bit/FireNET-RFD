import { useToastStore } from '@/lib/toastStore'
import { View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Toast from './Toast'

/**
 * Global toast host: renders every toast currently in `useToastStore` as a
 * stack pinned below the status bar.
 *
 * Mount once near the app root — toasts are triggered elsewhere by pushing
 * onto the shared store, not via props, so any part of the app can surface
 * a toast without prop drilling.
 *
 * A plain absolutely-positioned overlay, NOT an RN `Modal`: on Android a Modal
 * is its own window and swallows every touch on the screen beneath it, so the
 * whole app froze while a toast was up. The catch is that an overlay renders
 * under other native modals, so a screen that shows its own `Modal` mounts a
 * second `<Toaster />` inside it (see SlideUpModal, History's media viewer).
 * Each copy reads the same store and dismissing is idempotent, so a duplicate
 * hidden behind the modal is harmless.
 *
 * @returns null while there are no toasts
 */
export default function Toaster() {
  const toasts = useToastStore((s) => s.toasts)
  const dismiss = useToastStore((s) => s.dismiss)
  const insets = useSafeAreaInsets()

  if (toasts.length === 0) return null

  return (
    // box-none: only the toasts themselves take touches; the gaps pass through to the screen.
    <View
      style={{ pointerEvents: 'box-none', position: 'absolute', top: insets.top + 8, left: 16, right: 16, gap: 8, zIndex: 1000, elevation: 1000 }}
    >
      {toasts.map((t) => (
        <Toast key={t.id} message={t.message} type={t.type} duration={t.duration} onClose={() => dismiss(t.id)} />
      ))}
    </View>
  )
}
