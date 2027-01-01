/**
 * Microphone capture: constraints, the worklet pipeline and the keeper that
 * holds the stream open across page re-renders.
 *
 * React and the engine API come from the page entry; everything else is
 * imported. The factory runs once per bundle evaluation, so HMR reloads it whole.
 */
import { CAPTURE_WORKLET_SOURCE } from './capture-worklet.js'
import { ENGINE_HOST } from '../../lib/contracts.js'
import { captureSources } from './sources.js'
import { createResampler } from './resampler.js'

/** @param {{React, WS_ORIGIN, engineNotify, engineStore, getEngineToken, useEngineState}} deps */
export function createMicrophone({ React, WS_ORIGIN, engineNotify, engineStore, getEngineToken, useEngineState }) {
  const MIC_MODES = {
    clean: { echoCancellation: true, noiseSuppression: false, autoGainControl: true },
    raw: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    call: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  }

  const micConstraints = (mode, deviceId) => ({
    audio: {
      channelCount: 1,
      sampleRate: { ideal: 48000 },
      ...(MIC_MODES[mode] ?? MIC_MODES.clean),
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
  })

  const openMicrophone = async (mode, deviceId) => {
    try {
      return await navigator.mediaDevices.getUserMedia(micConstraints(mode, deviceId))
    } catch (error) {
      const gone = error && (error.name === 'OverconstrainedError' || error.name === 'NotFoundError')
      if (!deviceId || !gone) throw error
      console.warn('[dsh-meeting] the saved microphone is unavailable, using the system default')
      return navigator.mediaDevices.getUserMedia(micConstraints(mode, ''))
    }
  }

  function useMicrophone(recording) {
    React.useEffect(() => {
      if (!recording) {
        if (engineStore.captureError || engineStore.remoteSilent) {
          engineStore.captureError = null
          engineStore.remoteSilent = false
          engineNotify()
        }
        return undefined
      }
      if (engineStore.captureError || engineStore.remoteSilent) {
        engineStore.captureError = null
        engineStore.remoteSilent = false
        engineNotify()
      }
      let stream = null
      let audio = null
      let node = null
      let gain = null
      let socket = null
      let disposed = false
      let reconnectTimer = null
      let statsTimer = null
      const queue = []
      let queued = 0
      let carry = new Int16Array(0)
      let tracked = false
      let channels = 1
      let sentSamples = 0
      let droppedSamples = 0
      let reconnects = 0
      let keepAlive = null
      let keepAliveGain = null
      let silentSource = null
      let micLabel = ''
      let peak = 0
      let remotePeak = 0
      let remoteDropped = 0
      let silentReports = 0
      let lastDropStatsAt = 0
      let detachAudio = null
      const remoteAudioState = engineStore.state.remoteAudio
      const remoteReady =
        remoteAudioState == null ? Boolean(engineStore.state.remoteAudioPort) : remoteAudioState.status === 'ready'
      const plan = captureSources({
        micEnabled: engineStore.state.micEnabled,
        remoteMeeting: engineStore.state.remoteMeeting,
        remoteReady,
      })
      const micEnabled = plan.mic
      const remotePort = plan.remote ? engineStore.state.remoteAudioPort : null
      let remoteSocket = null
      let remoteTimer = null
      const MAX_QUEUED = 16000 * 20
      const FLUSH_SAMPLES = 640
      const maxQueuedValues = () => MAX_QUEUED * channels
      const flushValues = () => FLUSH_SAMPLES * channels
      const flush = () => {
        if (!socket || socket.readyState !== 1) return
        while (queue.length > 0) {
          const chunk = queue.shift()
          queued -= chunk.length
          try {
            socket.send(chunk.buffer)
            sentSamples += chunk.length / channels
          } catch {
            return
          }
        }
      }
      const sendStats = () => {
        if (!socket || socket.readyState !== 1 || !audio) return
        const payload = {
          type: 'stats',
          sent: sentSamples / 16000,
          dropped: droppedSamples / 16000,
          reconnects,
          queued: queued / channels / 16000,
          state: audio.state,
          hidden: document.hidden,
          focused: document.hasFocus(),
          // What the capture actually costs, so a silent quality problem is
          // visible in the engine log instead of only in the WAV: the device and
          // the graph rate, plus the loudest sample since the last frame.
          mic: micLabel,
          rate: audio.sampleRate,
          peak,
          remotePeak,
          remoteDropped,
        }
        if (remotePort) {
          silentReports = remotePeak < 0.0005 ? silentReports + 1 : 0
          // A quiet minute is worth a hint; a pause between sentences is not.
          const silent = silentReports >= 12
          if (Boolean(engineStore.remoteSilent) !== silent) {
            engineStore.remoteSilent = silent
            engineNotify()
          }
        }
        peak = 0
        remotePeak = 0
        try {
          socket.send(JSON.stringify(payload))
        } catch {}
      }
      const reportDrop = () => {
        const now = Date.now()
        if (now - lastDropStatsAt < 500) return
        lastDropStatsAt = now
        sendStats()
      }
      const enqueue = pcm => {
        queue.push(pcm)
        queued += pcm.length
        let lost = false
        while (queued > maxQueuedValues() && queue.length > 1) {
          const dropped = queue.shift()
          queued -= dropped.length
          droppedSamples += dropped.length / channels
          lost = true
        }
        flush()
        if (lost) reportDrop()
      }
      const connect = async () => {
        if (disposed) return
        const token = await getEngineToken()
        if (disposed) return
        const trackQuery = tracked ? plan.trackQuery : ''
        const separator = trackQuery ? '&' : '?'
        const ws = new WebSocket(`${WS_ORIGIN}/ingest${trackQuery}${separator}token=${encodeURIComponent(token)}`)
        socket = ws
        ws.onopen = () => flush()
        ws.onerror = () => {
          try {
            ws.close()
          } catch {}
        }
        ws.onclose = () => {
          if (socket === ws) socket = null
          if (disposed) return
          reconnects += 1
          reconnectTimer = setTimeout(() => void connect(), 1500)
        }
      }
      const startFallback = async () => {
        audio = new AudioContext({ sampleRate: 16000 })
        const resumeAudio = () => {
          if (audio && audio.state === 'suspended') void audio.resume()
        }
        document.addEventListener('visibilitychange', resumeAudio)
        audio.addEventListener('statechange', resumeAudio)
        detachAudio = () => {
          document.removeEventListener('visibilitychange', resumeAudio)
          audio.removeEventListener('statechange', resumeAudio)
        }
        resumeAudio()
        tracked = Boolean(audio.audioWorklet)
        if (!tracked && !micEnabled) {
          console.error('[dsh-meeting] system-audio-only recording needs AudioWorklet')
          return
        }
        channels = tracked ? Math.max(1, plan.channels) : 1
        const source = stream ? audio.createMediaStreamSource(stream) : null
        void connect()
        const micResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
        const remoteResampler = audio.sampleRate === 16000 ? null : createResampler(audio.sampleRate)
        const remoteUpsampler = audio.sampleRate === 16000 ? null : createResampler(16000, audio.sampleRate)
        const toPcm = (float32, resampler, which) => {
          const float = resampler ? resampler.push(float32) : float32
          if (!float || float.length === 0) return new Int16Array(0)
          const pcm = new Int16Array(float.length)
          let loudest = 0
          for (let i = 0; i < float.length; i++) {
            const value = Math.max(-1, Math.min(1, float[i] || 0))
            pcm[i] = Math.round(value * 32767)
            const level = value < 0 ? -value : value
            if (level > loudest) loudest = level
          }
          if (which === 'remote') {
            if (loudest > remotePeak) remotePeak = loudest
          } else if (loudest > peak) {
            peak = loudest
          }
          return pcm
        }
        const pushFrame = (micPcm, remotePcm) => {
          const frames = Math.max(micPcm ? micPcm.length : 0, remotePcm ? remotePcm.length : 0)
          if (frames === 0) return
          let pcm
          if (channels === 1) {
            pcm = micPcm && micPcm.length === frames ? micPcm : new Int16Array(frames)
          } else {
            pcm = new Int16Array(frames * channels)
            for (let i = 0; i < frames; i++) {
              pcm[i * channels] = micPcm && i < micPcm.length ? micPcm[i] : 0
              pcm[i * channels + 1] = remotePcm && i < remotePcm.length ? remotePcm[i] : 0
            }
          }
          const merged = new Int16Array(carry.length + pcm.length)
          merged.set(carry)
          merged.set(pcm, carry.length)
          let offset = 0
          while (merged.length - offset >= flushValues()) {
            enqueue(merged.slice(offset, offset + flushValues()))
            offset += flushValues()
          }
          carry = merged.slice(offset)
        }
        if (audio.audioWorklet) {
          const code = CAPTURE_WORKLET_SOURCE
          const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }))
          await audio.audioWorklet.addModule(url)
          URL.revokeObjectURL(url)
          node = new AudioWorkletNode(audio, 'dsh-meeting-capture', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { sampleRate: audio.sampleRate },
          })
          node.port.onmessage = event => {
            const message = event.data
            if (!message) return
            if (message.type === 'dropped') {
              remoteDropped += Math.round(((Number(message.samples) || 0) * 16000) / audio.sampleRate)
              reportDrop()
              return
            }
            if (!micEnabled) {
              if (message.remote) pushFrame(toPcm(message.remote, remoteResampler, 'remote'), null)
              return
            }
            if (!message.mic) return
            pushFrame(
              toPcm(message.mic, micResampler, 'mic'),
              channels === 2 && message.remote ? toPcm(message.remote, remoteResampler, 'remote') : null,
            )
          }
        } else {
          node = audio.createScriptProcessor(4096, 1, 1)
          node.onaudioprocess = event =>
            pushFrame(toPcm(event.inputBuffer.getChannelData(0), micResampler, 'mic'), null)
        }
        if (remotePort) {
          const remoteStillReady = () => {
            const current = engineStore.state
            if (current.remoteAudioPort !== remotePort) return false
            return !current.remoteAudio || current.remoteAudio.status === 'ready'
          }
          const connectRemote = () => {
            if (disposed) return
            if (!remoteStillReady()) {
              remoteTimer = setTimeout(connectRemote, 1500)
              return
            }
            let ws
            try {
              const token = engineStore.state.remoteAudioToken || ''
              ws = new WebSocket(
                `ws://${ENGINE_HOST}:${remotePort}/audio${token ? `?token=${encodeURIComponent(token)}` : ''}`,
              )
            } catch {
              remoteTimer = setTimeout(connectRemote, 1500)
              return
            }
            remoteSocket = ws
            ws.binaryType = 'arraybuffer'
            ws.onmessage = event => {
              if (!node || !event.data || !event.data.byteLength) return
              try {
                const pcm = new Int16Array(event.data)
                let float = new Float32Array(pcm.length)
                for (let i = 0; i < pcm.length; i++) float[i] = pcm[i] / 32768
                if (remoteUpsampler) float = remoteUpsampler.push(float)
                if (float.length > 0) node.port.postMessage({ pcmFloat: float }, [float.buffer])
              } catch {}
            }
            ws.onerror = () => {
              try {
                ws.close()
              } catch {}
            }
            ws.onclose = () => {
              if (remoteSocket === ws) remoteSocket = null
              if (!disposed) remoteTimer = setTimeout(connectRemote, 1500)
            }
          }
          connectRemote()
        }
        statsTimer = setInterval(sendStats, 5000)
        gain = audio.createGain()
        gain.gain.value = 0
        let driver = source
        if (!driver) {
          silentSource = audio.createConstantSource()
          silentSource.offset.value = 0
          silentSource.start()
          driver = silentSource
        }
        driver.connect(node)
        node.connect(gain)
        gain.connect(audio.destination)
        keepAlive = audio.createOscillator()
        keepAlive.frequency.value = 20
        keepAliveGain = audio.createGain()
        keepAliveGain.gain.value = 1e-4
        keepAlive.connect(keepAliveGain)
        keepAliveGain.connect(audio.destination)
        keepAlive.start()
      }
      const start = async () => {
        const { micProcessing, micDeviceId } = engineStore.state
        if (micEnabled) {
          stream = await openMicrophone(micProcessing, micDeviceId)
          if (disposed) return
          const track = stream.getAudioTracks()[0]
          micLabel = track ? track.label : ''
        }
        await startFallback()
      }
      start().catch(error => {
        if (disposed) return
        engineStore.captureError = error && typeof error.name === 'string' && error.name ? error.name : 'CaptureError'
        engineNotify()
        console.error('[dsh-meeting] microphone unavailable:', error)
      })
      return () => {
        disposed = true
        if (detachAudio) detachAudio()
        if (reconnectTimer) clearTimeout(reconnectTimer)
        if (statsTimer) clearInterval(statsTimer)
        try {
          remoteSocket && remoteSocket.close()
        } catch {}
        if (remoteTimer) clearTimeout(remoteTimer)
        try {
          silentSource && silentSource.stop()
        } catch {}
        try {
          silentSource && silentSource.disconnect()
        } catch {}
        try {
          keepAlive && keepAlive.stop()
        } catch {}
        try {
          keepAlive && keepAlive.disconnect()
        } catch {}
        try {
          keepAliveGain && keepAliveGain.disconnect()
        } catch {}
        try {
          node && node.disconnect()
        } catch {}
        try {
          gain && gain.disconnect()
        } catch {}
        try {
          stream && stream.getTracks().forEach(track => track.stop())
        } catch {}
        try {
          socket && socket.close()
        } catch {}
        try {
          audio && audio.close()
        } catch {}
      }
    }, [recording])
  }

  function MicrophoneKeeper() {
    const state = useEngineState()
    useMicrophone(state.status === 'recording')
    return null
  }

  return { MicrophoneKeeper }
}
