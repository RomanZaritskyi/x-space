import { ArrowUp, Bell, Camera, Check, ChevronLeft, ChevronRight, CircleAlert, History, LogOut, Moon, Settings, Sun, Trash2, X } from 'lucide-react'

const icons = {
  left: ChevronLeft,
  right: ChevronRight,
  close: X,
  settings: Settings,
  bell: Bell,
  history: History,
  send: ArrowUp,
  check: Check,
  alert: CircleAlert,
  out: LogOut,
  sun: Sun,
  moon: Moon,
  camera: Camera,
  trash: Trash2,
}

export function Icon({ name }: { name: keyof typeof icons }) {
  const Glyph = icons[name]
  return <Glyph className="glyph" />
}
