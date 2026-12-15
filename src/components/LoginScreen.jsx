import React, { useState } from 'react';
import { Lock, ArrowRight } from 'lucide-react';

export default function LoginScreen({ isDefaultPassword, onSuccess }) {
  const [username, setUsername] = useState(isDefaultPassword ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr('');
    try {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        setErr(d.error || '登录失败');
      } else {
        onSuccess(d);
      }
    } catch {
      setErr('连接服务器失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="app-shell"
      style={{
        display: 'grid',
        placeItems: 'center',
        padding: 20,
      }}
    >
      <form
        onSubmit={handleSubmit}
        style={{
          width: '100%',
          maxWidth: 380,
          padding: '28px 24px',
          borderRadius: 14,
          border: '1px solid var(--line-strong)',
          background: 'var(--bg-elev)',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="brand-mark">C</span>
          <div>
            <div style={{ fontWeight: 700, fontSize: 16, letterSpacing: '0.03em' }}>CINEVAULT</div>
            <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>私人片库 · 请验证身份进入</div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>账号</label>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="用户名"
            autoFocus
            className="search-input"
            style={{ width: '100%', height: 38, paddingLeft: 12, fontSize: 13.5 }}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <label style={{ fontSize: 12, color: 'var(--muted)' }}>密码</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="输入访问密码"
            className="search-input"
            style={{ width: '100%', height: 38, paddingLeft: 12, fontSize: 13.5 }}
          />
        </div>

        {isDefaultPassword && (
          <div
            style={{
              padding: '7px 10px',
              borderRadius: 8,
              background: 'var(--amber-soft)',
              border: '1px solid rgba(229,169,60,0.3)',
              color: 'var(--amber)',
              fontSize: 11.5,
              fontFamily: 'var(--font-mono)',
            }}
          >
            默认账号 admin · 默认密码 8888（进入后请及时修改）
          </div>
        )}

        {err && <div style={{ color: '#ff9c9c', fontSize: 12.5 }}>{err}</div>}

        <button
          type="submit"
          className="btn-primary"
          style={{ width: '100%', justifyContent: 'center', height: 40, marginTop: 4 }}
          disabled={busy}
        >
          <Lock size={14} />
          {busy ? '验证中...' : '进入片库'}
          <ArrowRight size={14} />
        </button>
      </form>
    </div>
  );
}
