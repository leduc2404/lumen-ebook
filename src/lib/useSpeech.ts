import { useCallback, useEffect, useRef, useState } from 'react'
import { clamp } from '@/lib/utils'

export interface SpeechStartOptions {
  rate: number
  voiceUri?: string
  onFinish?: () => void
}

export interface SpeechState {
  supported: boolean
  speaking: boolean
  paused: boolean
  index: number
  total: number
  sentence: string
}

export function useSpeech() {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window
  const [state, setState] = useState<SpeechState>({
    supported,
    speaking: false,
    paused: false,
    index: 0,
    total: 0,
    sentence: '',
  })

  const sentencesRef = useRef<string[]>([])
  const indexRef = useRef(0)
  const onFinishRef = useRef<(() => void) | null>(null)
  const rateRef = useRef(1)
  const voiceRef = useRef('')
  const generationRef = useRef(0)
  const runningRef = useRef(false)

  const speakIndex = useCallback(function runSpeak(index: number) {
    const list = sentencesRef.current
    if (index < 0 || index >= list.length) {
      runningRef.current = false
      const finish = onFinishRef.current
      onFinishRef.current = null
      setState((previous) => ({
        ...previous,
        speaking: false,
        paused: false,
        index: previous.total,
        sentence: '',
      }))
      if (finish) window.setTimeout(finish, 40)
      return
    }

    indexRef.current = index
    const utterance = new SpeechSynthesisUtterance(list[index])
    const voices = window.speechSynthesis.getVoices()
    const voice = voices.find((item) => item.voiceURI === voiceRef.current)
    if (voice) {
      utterance.voice = voice
      utterance.lang = voice.lang
    } else {
      utterance.lang = 'vi-VN'
    }
    utterance.rate = rateRef.current

    const generation = generationRef.current
    utterance.onend = () => {
      if (generation !== generationRef.current || !runningRef.current) return
      if (window.speechSynthesis.paused) return
      runSpeak(index + 1)
    }
    utterance.onerror = (event) => {
      if (generation !== generationRef.current || !runningRef.current) return
      if (event.error === 'interrupted' || event.error === 'canceled') return
      runSpeak(index + 1)
    }

    setState((previous) => ({
      ...previous,
      speaking: true,
      paused: false,
      index,
      total: list.length,
      sentence: list[index],
    }))
    window.speechSynthesis.speak(utterance)
  }, [])

  const start = useCallback(
    (sentences: string[], options: SpeechStartOptions) => {
      if (!supported || sentences.length === 0) return false
      window.speechSynthesis.cancel()
      generationRef.current += 1
      const generation = generationRef.current
      runningRef.current = true
      sentencesRef.current = sentences
      indexRef.current = 0
      rateRef.current = clamp(options.rate, 0.5, 2)
      voiceRef.current = options.voiceUri ?? ''
      onFinishRef.current = options.onFinish ?? null
      setState({
        supported,
        speaking: true,
        paused: false,
        index: 0,
        total: sentences.length,
        sentence: sentences[0] ?? '',
      })
      window.setTimeout(() => {
        if (generation !== generationRef.current || !runningRef.current) return
        speakIndex(0)
      }, 70)
      return true
    },
    [supported, speakIndex],
  )

  const stop = useCallback(() => {
    generationRef.current += 1
    runningRef.current = false
    onFinishRef.current = null
    sentencesRef.current = []
    setState((previous) => ({
      ...previous,
      speaking: false,
      paused: false,
      index: 0,
      total: 0,
      sentence: '',
    }))
    if (supported) window.speechSynthesis.cancel()
  }, [supported])

  const togglePause = useCallback(() => {
    if (!supported || !runningRef.current) return
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume()
      setState((previous) => ({ ...previous, paused: false }))
    } else {
      window.speechSynthesis.pause()
      setState((previous) => ({ ...previous, paused: true }))
    }
  }, [supported])

  const jumpTo = useCallback(
    (index: number) => {
      const list = sentencesRef.current
      if (!supported || list.length === 0) return
      const target = clamp(index, 0, list.length - 1)
      window.speechSynthesis.cancel()
      generationRef.current += 1
      const generation = generationRef.current
      runningRef.current = true
      indexRef.current = target
      setState((previous) => ({ ...previous, index: target, paused: false }))
      window.setTimeout(() => {
        if (generation !== generationRef.current || !runningRef.current) return
        speakIndex(target)
      }, 70)
    },
    [supported, speakIndex],
  )

  const next = useCallback(() => jumpTo(indexRef.current + 1), [jumpTo])
  const previous = useCallback(() => jumpTo(indexRef.current - 1), [jumpTo])

  useEffect(
    () => () => {
      generationRef.current += 1
      runningRef.current = false
      if (supported) window.speechSynthesis.cancel()
    },
    [supported],
  )

  return { state, supported, start, stop, togglePause, next, previous }
}
