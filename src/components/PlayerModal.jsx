import React, { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Maximize,
  X,
  Lock,
  Bookmark,
  Trash2,
  Smartphone,
} from 'lucide-react';

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

const QUALITY_PRESETS = [
  { label: '自动 / 原画', mode: 'auto', bitrate: 120000000 },
  { label: '4K 转码 (40M)', mode: 'transcode', bitrate: 40000000 },
  { label: '1080p 高码 (16M)', mode: 'transcode', bitrate: 16000000 },
  { label: '1080p 流畅 (8M)', mode: 'transcode', bitrate: 8000000 },
  { label: '720p 省流 (4M)', mode: 'transcode', bitrate: 4000000 },
];

export default function PlayerModal({ item, startAt = null, onClose, onProgressSaved, onLockItem }) {
  const wrapRef = useRef(null);
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const sessionRef = useRef({ playSessionId: '', mediaSourceId: '' });
  const hideTimerRef = useRef(null);

  const [detail, setDetail] = useState(null);
  const [bookmarks, setBookmarks] = useState([]);
  const [showBookmarks, setShowBookmarks] = useState(false);
  const [bmNote, setBmNote] = useState('');
  const [qualityIdx, setQualityIdx] = useState(0);
  const [audioIndex, setAudioIndex] = useState(null);
  const [subtitleIndex, setSubtitleIndex] = useState(null);
  const [rate, setRate] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(item.runtimeSec || 0);
  const [uiVisible, setUiVisible] = useState(true);
  const [statusMsg, setStatusMsg] = useState('正在准备流媒体...');
  const [errorMsg, setErrorMsg] = useState('');
  const [orientLock, setOrientLock] = useState('off'); // 'off' | 'landscape' | 'portrait'
  const [manualDeg, setManualDeg] = useState(0); // 0 | 90 | 180 | 270
  const [winSize, setWinSize] = useState({ w: window.innerWidth, h: window.innerHeight });

  useEffect(() => {
    const onResize = () => setWinSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      try {
        window.screen?.orientation?.unlock?.();
      } catch {}
    };
  }, []);

  async function cycleOrientLock() {
    const next = orientLock === 'off' ? 'landscape' : orientLock === 'landscape' ? 'portrait' : 'off';
    setOrientLock(next);
    if (next === 'off') {
      try {
        window.screen?.orientation?.unlock?.();
      } catch {}
      return;
    }
    try {
      await window.screen?.orientation?.lock?.(next);
    } catch {
      // iOS Safari / desktop browsers reject orientation.lock(); CSS fallback below handles it automatically
    }
  }

  function cycleManualRotate() {
    setManualDeg((d) => (d + 90) % 360);
  }

  const effectiveDeg = (() => {
    if (manualDeg !== 0) return manualDeg;
    if (orientLock === 'landscape' && winSize.h > winSize.w) return 90;
    if (orientLock === 'portrait' && winSize.w > winSize.h) return 90;
    return 0;
  })();

  const rotatedBackdropStyle =
    effectiveDeg === 90 || effectiveDeg === 270
      ? {
          width: `${winSize.h}px`,
          height: `${winSize.w}px`,
          top: '50%',
          left: '50%',
          right: 'auto',
          bottom: 'auto',
          transform: `translate(-50%, -50%) rotate(${effectiveDeg}deg)`,
        }
      : effectiveDeg === 180
      ? { transform: 'rotate(180deg)' }
      : undefined;

  // Load full item metadata
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/item/${item.id}`)
      .then((r) => {
        if (!r.ok) throw new Error('无法读取视频详情');
        return r.json();
      })
      .then((d) => {
        if (cancelled) return;
        setDetail(d);
        setBookmarks(d.bookmarks || []);
        if (d.runtimeSec) setDuration(d.runtimeSec);
        const defAudio = d.audioTracks?.find((a) => a.isDefault) || d.audioTracks?.[0];
        const defSub = d.subtitleTracks?.find((s) => s.isDefault);
        setAudioIndex(defAudio ? defAudio.index : null);
        setSubtitleIndex(defSub ? defSub.index : -1);
      })
      .catch((e) => setErrorMsg(e.message));
    return () => {
      cancelled = true;
    };
  }, [item.id]);

  // Start / reload stream whenever stream parameters change
  useEffect(() => {
    if (!detail) return;
    let cancelled = false;
    const preset = QUALITY_PRESETS[qualityIdx];
    const resumeAt =
      currentTime > 3 ? currentTime : startAt !== null ? startAt : detail.resumeSec || 0;

    async function loadStream() {
      setErrorMsg('');
      setStatusMsg(preset.mode === 'transcode' ? '正在启动 NVENC 硬件转码...' : '正在加载视频流...');
      try {
        const resp = await fetch(`/api/playback/${item.id}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: preset.mode,
            maxBitrate: preset.bitrate,
            audioIndex,
            subtitleIndex,
          }),
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({}));
          throw new Error(err.error || `请求流失败 (${resp.status})`);
        }
        const pb = await resp.json();
        if (cancelled) return;

        sessionRef.current = {
          playSessionId: pb.playSessionId,
          mediaSourceId: pb.mediaSourceId,
        };

        const video = videoRef.current;
        if (!video) return;
        if (hlsRef.current) {
          hlsRef.current.destroy();
          hlsRef.current = null;
        }

        const onReadyToPlay = () => {
          setStatusMsg('');
          if (resumeAt > 0 && Number.isFinite(resumeAt)) {
            try {
              video.currentTime = resumeAt;
            } catch {}
          }
          video.playbackRate = rate;
          video.play().catch(() => {});
        };

        if (pb.kind === 'hls') {
          if (Hls.isSupported()) {
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              maxBufferLength: 30,
            });
            hlsRef.current = hls;
            hls.on(Hls.Events.MANIFEST_PARSED, onReadyToPlay);
            hls.on(Hls.Events.ERROR, (_, data) => {
              if (data.fatal) {
                setErrorMsg(`流播放异常 (${data.details})，请切换画质档位重试`);
              }
            });
            hls.attachMedia(video);
            hls.loadSource(pb.url);
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = pb.url;
            video.addEventListener('loadedmetadata', onReadyToPlay, { once: true });
          } else {
            setErrorMsg('当前浏览器不支持 HLS 播放');
          }
        } else {
          video.src = pb.url;
          video.addEventListener('loadedmetadata', onReadyToPlay, { once: true });
        }

        fetch('/api/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: item.id,
            mediaSourceId: pb.mediaSourceId,
            playSessionId: pb.playSessionId,
            positionSec: resumeAt,
            state: 'start',
          }),
        }).catch(() => {});
      } catch (e) {
        if (!cancelled) setErrorMsg(e.message || '加载失败');
      }
    }

    loadStream();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, qualityIdx, audioIndex, subtitleIndex]);

  // Report playback progress periodically + pagehide + cleanup on unmount
  useEffect(() => {
    const sendBeaconStop = () => {
      const v = videoRef.current;
      if (!v || !sessionRef.current.mediaSourceId) return;
      navigator.sendBeacon?.(
        '/api/progress',
        JSON.stringify({
          itemId: item.id,
          mediaSourceId: sessionRef.current.mediaSourceId,
          playSessionId: sessionRef.current.playSessionId,
          positionSec: v.currentTime || 0,
          state: 'stop',
        })
      );
    };
    window.addEventListener('pagehide', sendBeaconStop);

    const iv = setInterval(() => {
      const v = videoRef.current;
      if (!v || !sessionRef.current.mediaSourceId) return;
      fetch('/api/progress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId: item.id,
          mediaSourceId: sessionRef.current.mediaSourceId,
          playSessionId: sessionRef.current.playSessionId,
          positionSec: v.currentTime || 0,
          state: v.paused ? 'pause' : 'progress',
        }),
      }).catch(() => {});
    }, 10000);

    return () => {
      window.removeEventListener('pagehide', sendBeaconStop);
      clearInterval(iv);
      const v = videoRef.current;
      const pos = v?.currentTime || 0;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (sessionRef.current.mediaSourceId) {
        fetch('/api/progress', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId: item.id,
            mediaSourceId: sessionRef.current.mediaSourceId,
            playSessionId: sessionRef.current.playSessionId,
            positionSec: pos,
            state: 'stop',
          }),
        })
          .then(() => onProgressSaved?.())
          .catch(() => {});
      }
    };
  }, [item.id, onProgressSaved]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') seekBy(15);
      else if (e.key === 'ArrowLeft') seekBy(-15);
      else if (e.key === 'f' || e.key === 'F') toggleFullscreen();
      else if (e.key === 'm' || e.key === 'M') toggleMute();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  function pokeUi() {
    setUiVisible(true);
    clearTimeout(hideTimerRef.current);
    hideTimerRef.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setUiVisible(false);
    }, 2800);
  }

  function togglePlay() {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
    pokeUi();
  }

  function seekBy(delta) {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = Math.max(0, Math.min(v.duration || duration || 0, v.currentTime + delta));
    pokeUi();
  }

  function toggleMute() {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  }

  function toggleFullscreen() {
    const el = wrapRef.current;
    if (!el) return;
    if (!document.fullscreenElement) el.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  }

  async function handleAddBookmark(e) {
    e?.preventDefault();
    const t = Math.floor(videoRef.current?.currentTime || currentTime || 0);
    const r = await fetch(`/api/bookmarks/${item.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeSec: t, note: bmNote || `书签 ${fmtTime(t)}` }),
    });
    if (r.ok) {
      const d = await r.json();
      setBookmarks(d.bookmarks || []);
      setBmNote('');
      setShowBookmarks(true);
      onProgressSaved?.();
    }
  }

  async function handleDeleteBookmark(bmId) {
    const r = await fetch(`/api/bookmarks/${item.id}/${bmId}`, { method: 'DELETE' });
    if (r.ok) {
      const d = await r.json();
      setBookmarks(d.bookmarks || []);
      onProgressSaved?.();
    }
  }

  return (
    <div
      ref={wrapRef}
      className={`player-backdrop ${!uiVisible && playing ? 'player-hidden-ui' : ''}`}
      style={rotatedBackdropStyle}
      onMouseMove={pokeUi}
      onTouchStart={pokeUi}
    >
      <div className="player-topbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <button className="mini-btn" onClick={onClose} title="返回 (Esc)">
            <X size={15} /> 关闭
          </button>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 14, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {item.name}
            </div>
            <div style={{ fontSize: 11, color: '#9ca3af', fontFamily: 'var(--font-mono)' }}>
              {(detail?.badges || item.badges || []).join(' · ')}
            </div>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <button
            className={`mini-btn ${orientLock !== 'off' ? 'play' : ''}`}
            onClick={cycleOrientLock}
            title="临时锁定横屏/竖屏（退出播放自动恢复）"
          >
            <Smartphone size={13} />
            {orientLock === 'landscape' ? '锁横屏' : orientLock === 'portrait' ? '锁竖屏' : '锁方向'}
          </button>
          <button
            className={`mini-btn ${manualDeg !== 0 ? 'play' : ''}`}
            onClick={cycleManualRotate}
            title="手动旋转画面 90°（适合侧躺）"
          >
            <RotateCw size={13} />
            {manualDeg !== 0 ? `${manualDeg}°` : '旋转'}
          </button>
          {!item.locked && (
            <button
              className="mini-btn"
              onClick={() => {
                onLockItem?.(item);
                onClose();
              }}
              title="立即移入保险箱并退出播放"
            >
              <Lock size={13} /> 移入保险箱
            </button>
          )}
        </div>
      </div>

      <div className="player-video-wrap" onClick={togglePlay}>
        <video
          ref={videoRef}
          className="player-video"
          playsInline
          onPlay={() => setPlaying(true)}
          onPause={() => {
            setPlaying(false);
            setUiVisible(true);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
          onLoadedMetadata={(e) => {
            if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
              setDuration(e.currentTarget.duration);
            }
          }}
          onError={() => {
            if (qualityIdx === 0) {
              setQualityIdx(2); // Auto-fallback from Direct Play to 1080p NVENC transcode
            }
          }}
        />
        {(statusMsg || errorMsg) && (
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              padding: '10px 16px',
              borderRadius: 10,
              background: 'rgba(9,10,13,0.88)',
              border: '1px solid rgba(255,255,255,0.16)',
              fontSize: 13,
              color: errorMsg ? '#ff9c9c' : '#f4f3ee',
            }}
          >
            {errorMsg || statusMsg}
          </div>
        )}
      </div>

      <div className="player-controls" onClick={(e) => e.stopPropagation()}>
        {showBookmarks && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              padding: '8px 10px',
              borderRadius: 9,
              background: 'rgba(17,19,24,0.92)',
              border: '1px solid rgba(255,255,255,0.14)',
            }}
          >
            <form onSubmit={handleAddBookmark} style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="mono-cell" style={{ color: 'var(--amber)' }}>
                当前 {fmtTime(currentTime)}
              </span>
              <input
                type="text"
                value={bmNote}
                onChange={(e) => setBmNote(e.target.value)}
                placeholder="备注（可选，回车存书签）"
                className="search-input"
                style={{ width: 200, height: 26, paddingLeft: 8, fontSize: 12 }}
              />
              <button type="submit" className="mini-btn play">
                <Bookmark size={12} /> 存入此时间点
              </button>
            </form>
            {bookmarks.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {bookmarks.map((bm) => (
                  <div
                    key={bm.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '3px 7px',
                      borderRadius: 6,
                      background: 'rgba(255,255,255,0.06)',
                      border: '1px solid rgba(255,255,255,0.12)',
                      fontSize: 11.5,
                    }}
                  >
                    <button
                      onClick={() => {
                        if (videoRef.current) videoRef.current.currentTime = bm.timeSec;
                      }}
                      style={{ background: 'none', border: 'none', padding: 0, color: 'var(--amber)', fontFamily: 'var(--font-mono)' }}
                    >
                      {fmtTime(bm.timeSec)}
                    </button>
                    <span
                      onClick={() => {
                        if (videoRef.current) videoRef.current.currentTime = bm.timeSec;
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      {bm.note || '书签'}
                    </span>
                    <button
                      onClick={() => handleDeleteBookmark(bm.id)}
                      style={{ background: 'none', border: 'none', padding: 0, color: 'var(--muted)' }}
                      title="删除书签"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <input
          type="range"
          className="scrub-bar"
          min={0}
          max={Math.max(1, duration)}
          step={1}
          value={Math.min(currentTime, Math.max(1, duration))}
          onChange={(e) => {
            const v = videoRef.current;
            if (v) v.currentTime = Number(e.target.value);
          }}
        />
        <div className="ctrl-row">
          <div className="ctrl-group">
            <button className="mini-btn play" onClick={togglePlay}>
              {playing ? <Pause size={14} /> : <Play size={14} />}
              {playing ? '暂停' : '播放'}
            </button>
            <button className="mini-btn" onClick={() => seekBy(-15)}>
              <RotateCcw size={13} /> 15s
            </button>
            <button className="mini-btn" onClick={() => seekBy(15)}>
              <RotateCw size={13} /> 15s
            </button>
            <button className="mini-btn" onClick={toggleMute}>
              {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
            </button>
            <span className="mono-cell">
              {fmtTime(currentTime)} / {fmtTime(duration)}
            </span>
          </div>

          <div className="ctrl-group" style={{ flexWrap: 'wrap' }}>
            <select
              className="ctrl-select"
              value={qualityIdx}
              onChange={(e) => setQualityIdx(Number(e.target.value))}
              title="画质 / 转码"
            >
              {QUALITY_PRESETS.map((q, idx) => (
                <option key={q.label} value={idx}>
                  {q.label}
                </option>
              ))}
            </select>

            {detail?.audioTracks?.length > 0 && (
              <select
                className="ctrl-select"
                value={audioIndex ?? ''}
                onChange={(e) => setAudioIndex(Number(e.target.value))}
                title="音轨"
              >
                {detail.audioTracks.map((a) => (
                  <option key={a.index} value={a.index}>
                    音轨: {a.title}
                  </option>
                ))}
              </select>
            )}

            {detail?.subtitleTracks?.length > 0 && (
              <select
                className="ctrl-select"
                value={subtitleIndex ?? -1}
                onChange={(e) => setSubtitleIndex(Number(e.target.value))}
                title="字幕"
              >
                <option value={-1}>字幕: 关闭</option>
                {detail.subtitleTracks.map((s) => (
                  <option key={s.index} value={s.index}>
                    字幕: {s.title}
                  </option>
                ))}
              </select>
            )}

            <select
              className="ctrl-select"
              value={rate}
              onChange={(e) => {
                const next = Number(e.target.value);
                setRate(next);
                if (videoRef.current) videoRef.current.playbackRate = next;
              }}
              title="倍速"
            >
              {[1, 1.25, 1.5, 2].map((r) => (
                <option key={r} value={r}>
                  {r}x
                </option>
              ))}
            </select>

            <button
              className={`mini-btn ${showBookmarks ? 'play' : ''}`}
              onClick={() => setShowBookmarks((v) => !v)}
              title="时间点书签"
            >
              <Bookmark size={13} /> 书签{bookmarks.length > 0 ? ` (${bookmarks.length})` : ''}
            </button>

            <button className="mini-btn" onClick={toggleFullscreen} title="全屏 (F)">
              <Maximize size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
