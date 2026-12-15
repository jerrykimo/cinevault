import React, { useEffect, useState } from 'react';
import { Lock, Unlock, Play, Folder, RefreshCw, KeyRound, Delete } from 'lucide-react';

function fmtBytes(bytes) {
  if (!bytes) return '-';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

export default function VaultPanel({
  status,
  onStatusChange,
  onPlay,
  onOpenFolder,
  onUnlockItem,
  showToast,
}) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [items, setItems] = useState([]);
  const [privatePath, setPrivatePath] = useState('');

  const [showPinForm, setShowPinForm] = useState(false);
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');

  async function fetchVaultItems() {
    try {
      const r = await fetch('/api/vault/items');
      if (!r.ok) return;
      const d = await r.json();
      setItems(d.items || []);
      if (d.privatePath) setPrivatePath(d.privatePath);
    } catch {}
  }

  useEffect(() => {
    if (status.vaultUnlocked) fetchVaultItems();
    else setItems([]);
  }, [status.vaultUnlocked]);

  async function submitPin(code) {
    if (!code || busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/vault/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: code }),
      });
      const d = await r.json();
      if (!r.ok) {
        setErr(d.error || '密码错误');
        setPin('');
      } else {
        setPin('');
        showToast('保险箱已解锁');
        await onStatusChange();
      }
    } finally {
      setBusy(false);
    }
  }

  // Keyboard support for PIN entry when locked
  useEffect(() => {
    if (status.vaultUnlocked) return;
    const onKey = (e) => {
      if (/^[0-9]$/.test(e.key)) {
        setPin((prev) => {
          const next = (prev + e.key).slice(0, 8);
          if (next.length === 4 && status.isDefaultPin) {
            // Let Enter or auto-submit at 4 only if user presses Enter or clicks Unlock
          }
          return next;
        });
      } else if (e.key === 'Backspace') {
        setPin((prev) => prev.slice(0, -1));
      } else if (e.key === 'Enter') {
        submitPin(pin);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.vaultUnlocked, pin]);

  async function handleLockNow() {
    await fetch('/api/vault/lock', { method: 'POST' });
    showToast('保险箱已立即上锁');
    await onStatusChange();
  }

  async function handleChangePin(e) {
    e.preventDefault();
    const r = await fetch('/api/vault/change-pin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPin: oldPin, newPin }),
    });
    const d = await r.json();
    if (!r.ok) {
      showToast(d.error || '修改失败');
      return;
    }
    setOldPin('');
    setNewPin('');
    setShowPinForm(false);
    showToast('保险箱密码已更新');
    await onStatusChange();
  }

  async function handleRescan() {
    await fetch('/api/vault/rescan', { method: 'POST' });
    showToast('已触发 Jellyfin 扫库，稍等几秒刷新即可');
    setTimeout(fetchVaultItems, 2500);
  }

  if (!status.vaultUnlocked) {
    return (
      <div className="vault-box">
        <div
          style={{
            width: 44,
            height: 44,
            borderRadius: 12,
            background: 'var(--crimson-soft)',
            color: '#ff9c9c',
            display: 'grid',
            placeItems: 'center',
          }}
        >
          <Lock size={20} />
        </div>
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>私密保险箱已锁定</div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
            未解锁前，受保护文件夹与影片不会出现在任何接口或列表里
          </div>
          {status.isDefaultPin && (
            <div style={{ fontSize: 11.5, color: 'var(--amber)', marginTop: 6, fontFamily: 'var(--font-mono)' }}>
              初始默认密码：8888（解锁后可改）
            </div>
          )}
        </div>

        <div className="pin-dots">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className={`pin-dot ${i < pin.length ? 'filled' : ''}`} />
          ))}
        </div>

        {err && <div style={{ color: '#ff9c9c', fontSize: 12.5 }}>{err}</div>}

        <div className="keypad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
            <button
              key={k}
              className="key-btn"
              onClick={() => setPin((p) => (p + k).slice(0, 8))}
            >
              {k}
            </button>
          ))}
          <button className="key-btn" onClick={() => setPin((p) => p.slice(0, -1))} title="退格">
            <Delete size={17} style={{ margin: 'auto' }} />
          </button>
          <button className="key-btn" onClick={() => setPin((p) => (p + '0').slice(0, 8))}>
            0
          </button>
          <button
            className="key-btn"
            style={{ background: 'var(--amber)', color: '#090a0d', borderColor: 'var(--amber)', fontSize: 13 }}
            onClick={() => submitPin(pin)}
            disabled={busy || pin.length < 4}
          >
            解锁
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '12px 14px',
          borderRadius: 10,
          border: '1px solid rgba(62,201,141,0.3)',
          background: 'rgba(62,201,141,0.08)',
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 14, color: '#82e8ba' }}>
            保险箱已解锁（共 {items.length} 项受保护内容）
          </div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
            独立私密目录：{privatePath} · 也支持在任意片库点 🔒 加锁
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="mini-btn" onClick={handleRescan}>
            <RefreshCw size={13} /> 刷新扫描
          </button>
          <button className="mini-btn" onClick={() => setShowPinForm((v) => !v)}>
            <KeyRound size={13} /> 修改密码
          </button>
          <button className="mini-btn locked" onClick={handleLockNow}>
            <Lock size={13} /> 立即上锁
          </button>
        </div>
      </div>

      {showPinForm && (
        <form
          onSubmit={handleChangePin}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            padding: 12,
            borderRadius: 10,
            border: '1px solid var(--line-strong)',
            background: 'var(--bg-elev)',
            alignItems: 'center',
          }}
        >
          <input
            type="password"
            placeholder="当前密码"
            value={oldPin}
            onChange={(e) => setOldPin(e.target.value)}
            className="search-input"
            style={{ width: 150, paddingLeft: 10 }}
          />
          <input
            type="password"
            placeholder="新密码（至少4位）"
            value={newPin}
            onChange={(e) => setNewPin(e.target.value)}
            className="search-input"
            style={{ width: 170, paddingLeft: 10 }}
          />
          <button type="submit" className="btn-primary" style={{ height: 32, fontSize: 12 }}>
            保存新密码
          </button>
        </form>
      )}

      {items.length === 0 ? (
        <div
          style={{
            padding: 36,
            textAlign: 'center',
            borderRadius: 12,
            border: '1px dashed var(--line-strong)',
            color: 'var(--muted)',
            fontSize: 13,
          }}
        >
          保险箱里还没有内容。你可以把视频放进 <code>{privatePath}</code> 后点右上角「刷新扫描」，或者在片库/文件夹里点击任意项目的 <b>🔒</b> 按钮将其移入保险箱。
        </div>
      ) : (
        <div className="folder-table">
          {items.map((it) => (
            <div key={it.id} className="folder-row">
              <div style={{ color: '#ff9c9c', display: 'grid', placeItems: 'center' }}>
                {it.isFolder ? <Folder size={17} /> : <Lock size={15} />}
              </div>
              <div
                className="folder-name"
                onClick={() => (it.isFolder ? onOpenFolder(it) : onPlay(it))}
                title={it.path || it.name}
              >
                {it.name}
              </div>
              <div className="mono-cell hide-mobile">{(it.badges || []).slice(0, 3).join(' · ') || '-'}</div>
              <div className="mono-cell hide-mobile">{fmtBytes(it.sizeBytes)}</div>
              <div className="mono-cell">{it.isFolder ? '文件夹' : '受保护'}</div>
              <div className="row-actions">
                {!it.isFolder && (
                  <button className="mini-btn play" onClick={() => onPlay(it)}>
                    <Play size={12} /> 播放
                  </button>
                )}
                <button
                  className="mini-btn"
                  onClick={async () => {
                    await onUnlockItem(it);
                    fetchVaultItems();
                  }}
                  title="移出保险箱（恢复公开可见）"
                >
                  <Unlock size={12} /> 解锁
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
