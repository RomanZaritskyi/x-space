import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Icon } from './icons.tsx'

export type FrameProps = {
  title: ReactNode
  banner?: ReactNode
  footer?: ReactNode
  onClose?: () => void
  focus?: boolean
  children: ReactNode
}
export type Frame = (props: FrameProps) => ReactNode

function Content({ title, banner, footer, onClose, heading, children }: FrameProps & { heading: RefObject<HTMLHeadingElement | null> }) {
  return <div className="sheet-frame">
    <div className="sheet-head">
      <h2 id="sheet-title" ref={heading} tabIndex={-1}>{title}</h2>
      {onClose && <button className="icon" type="button" aria-label="Закрити" onClick={onClose}><Icon name="close" /></button>}
    </div>
    <div className="sheet-body">
      {banner}
      {children}
    </div>
    {footer && <div className="sheet-foot">{footer}</div>}
  </div>
}

export function Panel(props: FrameProps) {
  const panel = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    const node = panel.current
    const opener = document.activeElement
    if (props.focus) heading.current?.focus()
    return () => {
      if (node?.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus()
    }
  }, [])

  return <aside className="panel" ref={panel} aria-labelledby="sheet-title"
    onKeyDown={event => { if (event.key === 'Escape') props.onClose?.() }}>
    <Content {...props} heading={heading} />
  </aside>
}

export function Sheet(props: FrameProps) {
  const { onClose } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    heading.current?.focus()
    return () => node?.close()
  }, [])

  return <dialog className="sheet" ref={dialog} aria-labelledby="sheet-title"
    onCancel={event => {
      event.preventDefault()
      onClose?.()
    }}
    onClick={event => { if (event.target === event.currentTarget) onClose?.() }}>
    <Content {...props} heading={heading} />
  </dialog>
}
