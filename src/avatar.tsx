import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchPhotos, saveOwnPhoto } from './api.ts'
import type { Photos } from './api.ts'

const photoSize = 256

export async function preparePhoto(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const side = Math.min(image.naturalWidth, image.naturalHeight)
    const canvas = document.createElement('canvas')
    canvas.width = photoSize
    canvas.height = photoSize
    const context = canvas.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, photoSize, photoSize)
    context.drawImage(image, (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side,
      0, 0, photoSize, photoSize)
    return canvas.toDataURL('image/jpeg', 0.85)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function usePhotos(familyId: string | undefined) {
  const [photos, setPhotos] = useState<Photos>({})
  const request = useRef(0)

  const refresh = useCallback(async () => {
    if (!familyId) return
    const current = ++request.current
    try {
      const data = await fetchPhotos(familyId)
      if (current === request.current) setPhotos(data)
    } catch {
      return
    }
  }, [familyId])

  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      ++request.current
      window.removeEventListener('focus', refresh)
    }
  }, [refresh])

  async function save(photo: string | null) {
    await saveOwnPhoto(familyId!, photo)
    await refresh()
  }

  return { photos, save }
}

export function Face({ name, photo }: { name: string; photo?: string }) {
  return photo ? <img src={photo} alt="" /> : <>{name.charAt(0).toUpperCase()}</>
}

export function SantaHat() {
  return <svg className="santa" viewBox="0 0 40 28" aria-hidden="true">
    <path className="santa-cloth" d="M6 21C8 10 15 3 23 3c7 0 11 5 12.5 12-3-3.2-6-4.2-8.5-3.8 3 2.8 5 6.2 5.5 9.8z" />
    <circle className="santa-fur" cx="35" cy="16.5" r="3.8" />
    <rect className="santa-fur" x="2.5" y="19" width="33" height="7" rx="3.5" />
  </svg>
}
