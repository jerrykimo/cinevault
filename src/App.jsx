import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Film,
  Folder,
  Lock,
  Unlock,
  Play,
  Search,
  Info,
  X,
  ChevronRight,
  Clock,
  Shield,
  RefreshCw,
  User,
  LogOut,
  Bookmark,
  Trash2,
} from 'lucide-react';
import PlayerModal from './components/PlayerModal.jsx';
import VaultPanel from './components/VaultPanel.jsx';
import LoginScreen from './components/LoginScreen.jsx';

function fmtTimecode(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`
    : `${m}:${String(r).padStart(2, '0')}`;
}

function fmtDuration(sec) {
  if (!sec) return '-';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function fmtBytes(bytes) {
  if (!bytes) return '-';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / 1024 ** 2)} MB`;
}

export default function App() {
  const searchRef = useRef(null);
  const [auth, setAuth] = useState({ checked: false, authenticated: false, username: '', isDefaultPassword: false });
  const [showAcctModal, setShowAcctModal] = useState(false);
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [rescanning, setRescanning] = useState(false);
  const [tab, setTab] = useState('cinema'); // 'cinema' | 'folders' | 'history' | 'vault'
  const [historyItems, setHistoryItems] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [status, setStatus] = useState({
    vaultUnlocked: false,
    vaultExpiresAt: null,
    isDefaultPin: true,
    lockedCount: 0,
    jellyfinOk: true,
  });
  const [home, setHome] = useState({
    libraries: [],
    featured: [],
    resume: [],
    series: [],
    cinema: [],
    totalPublicCount: 0,
  });
  const [heroIdx, setHeroIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [activeSeries, setActiveSeries] = useState(null);
  const [activeSeasonIdx, setActiveSeasonIdx] = useState(0);

  // Search
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);

  // Folders
  const [crumbs, setCrumbs] = useState([]); // [{ id, name }]
  const [folderItems, setFolderItems] = useState([]);
  const [folderLoading, setFolderLoading] = useState(false);

  // Active player & detail drawer
  const [playingItem, setPlayingItem] = useState(null);
  const [playStartAt, setPlayStartAt] = useState(null);
  const [drawerItem, setDrawerItem] = useState(null);
  const [drawerBookmarks, setDrawerBookmarks] = useState([]);
  const [toast, setToast] = useState('');

  const showToast = useCallback((msg) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshStatusAndHome = useCallback(async () => {
    try {
      const aRes = await fetch('/api/auth/status');
      if (aRes.ok) {
        const aData = await aRes.json();
        setAuth({ checked: true, ...aData });
        if (!aData.authenticated) {
          setLoading(false);
          return;
        }
      }
      const [sRes, hRes] = await Promise.all([fetch('/api/status'), fetch('/api/home')]);
      if (sRes.status === 401 || hRes.status === 401) {
        setAuth((a) => ({ ...a, checked: true, authenticated: false }));
        return;
      }
      if (sRes.ok) setStatus(await sRes.json());
      if (hRes.ok) setHome(await hRes.json());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!drawerItem) {
      setDrawerBookmarks([]);
      return;
    }
    fetch(`/api/bookmarks/${drawerItem.id}`)
      .then((r) => (r.ok ? r.json() : { bookmarks: [] }))
      .then((d) => setDrawerBookmarks(d.bookmarks || []))
      .catch(() => {});
  }, [drawerItem]);

  useEffect(() => {
    refreshStatusAndHome();
  }, [refreshStatusAndHome]);

  // Countdown tick for unlocked vault
  const [nowMs, setNowMs] = useState(Date.now());
  useEffect(() => {
    if (!status.vaultUnlocked) return;
    const iv = setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (status.vaultExpiresAt && now >= status.vaultExpiresAt) {
        refreshStatusAndHome();
      }
    }, 1000);
    return () => clearInterval(iv);
  }, [status.vaultUnlocked, status.vaultExpiresAt, refreshStatusAndHome]);

  // Rotate spotlight
  useEffect(() => {
    if (!home.featured?.length) return;
    const iv = setInterval(() => {
      setHeroIdx((i) => (i + 1) % home.featured.length);
    }, 9000);
    return () => clearInterval(iv);
  }, [home.featured]);

  // Keyboard '/' shortcut to focus search
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && !playingItem) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playingItem]);

  // Debounced search
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    const t = setTimeout(async () => {
      const r = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      if (r.ok) {
        const d = await r.json();
        setSearchResults(d.items || []);
      }
    }, 220);
    return () => clearTimeout(t);
  }, [query, status.vaultUnlocked]);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const r = await fetch('/api/history');
      if (r.ok) {
        const d = await r.json();
        setHistoryItems(d.items || []);
      }
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'history' && auth.authenticated) {
      loadHistory();
    }
  }, [tab, auth.authenticated, status.vaultUnlocked, loadHistory]);

  const loadFolder = useCallback(async (fsPath = null, nextCrumbs = []) => {
    setFolderLoading(true);
    try {
      const url = fsPath ? `/api/folders?fsPath=${encodeURIComponent(fsPath)}` : '/api/folders';
      const r = await fetch(url);
      if (r.status === 403) {
        setTab('vault');
        return;
      }
      if (r.ok) {
        const d = await r.json();
        setFolderItems(d.items || []);
        setCrumbs(nextCrumbs);
      }
    } finally {
      setFolderLoading(false);
    }
  }, []);

  // Load root folders (or auto-enter if there is only one root library) when switching to Folders tab
  useEffect(() => {
    if (tab !== 'folders') return;
    if (crumbs.length === 0 && folderItems.length === 0) {
      fetch('/api/folders')
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const items = d?.items || [];
          if (items.length === 1 && items[0]?.fsPath) {
            loadFolder(items[0].fsPath, [{ fsPath: items[0].fsPath, name: items[0].name }]);
          } else {
            setFolderItems(items);
          }
        })
        .catch(() => {});
    }
  }, [tab, crumbs.length, folderItems.length, loadFolder]);

  async function handleLockItem(item) {
    const payload =
      item.fsPath && (item.isFolder || !item.id || String(item.id).startsWith('fs:'))
        ? { fsPath: item.fsPath, name: item.name }
        : { id: item.id };
    const r = await fetch('/api/vault/lock-item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (r.ok) {
      showToast(`已将「${item.name}」移入私密保险箱`);
      await refreshStatusAndHome();
      if (tab === 'folders') {
        const cur = crumbs[crumbs.length - 1];
        loadFolder(cur?.fsPath || null, crumbs);
      }
      if (drawerItem?.id === item.id && !status.vaultUnlocked) {
        setDrawerItem(null);
      }
    }
  }

  async function handleUnlockItem(item) {
    const r = await fetch('/api/vault/unlock-item', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, fsPath: item.fsPath || item.path }),
    });
    if (r.ok) {
      showToast(`已将「${item.name}」移出保险箱`);
      await refreshStatusAndHome();
      if (tab === 'folders') {
        const cur = crumbs[crumbs.length - 1];
        loadFolder(cur?.fsPath || null, crumbs);
      }
    }
  }

  async function handleQuickLockVault() {
    await fetch('/api/vault/lock', { method: 'POST' });
    showToast('保险箱已立即上锁');
    await refreshStatusAndHome();
    if (tab === 'folders') {
      loadFolder(null, []);
    }
  }

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setShowAcctModal(false);
    setPlayingItem(null);
    setDrawerItem(null);
    setAuth((a) => ({ ...a, authenticated: false }));
  }

  async function handleChangeAccountPassword(e) {
    e.preventDefault();
    const r = await fetch('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword: curPwd, newPassword: newPwd }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      showToast(d.error || '修改失败');
      return;
    }
    setCurPwd('');
    setNewPwd('');
    setShowAcctModal(false);
    showToast('访问密码已更新');
    refreshStatusAndHome();
  }

  if (!auth.checked) {
    return (
      <div className="app-shell" style={{ display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>
        加载中...
      </div>
    );
  }

  if (!auth.authenticated) {
    return (
      <LoginScreen
        isDefaultPassword={auth.isDefaultPassword}
        onSuccess={() => {
          setLoading(true);
          refreshStatusAndHome();
        }}
      />
    );
  }

  const remainingText = (() => {
    if (!status.vaultUnlocked || !status.vaultExpiresAt) return '';
    const s = Math.max(0, Math.floor((status.vaultExpiresAt - nowMs) / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  })();

  const hero = home.featured?.[heroIdx % Math.max(1, home.featured?.length || 1)];

  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          className="brand"
          onClick={() => {
            setQuery('');
            setTab('cinema');
          }}
        >
          <span className="brand-mark">C</span>
          <span>CINEVAULT</span>
          <span className="brand-sub">LAN · NVENC</span>
        </button>

        <nav className="nav-pills">
          <button
            className={`nav-pill ${tab === 'cinema' && !searchResults ? 'active' : ''}`}
            onClick={() => {
              setQuery('');
              setTab('cinema');
            }}
          >
            <Film size={14} /> 影院精选
          </button>
          <button
            className={`nav-pill ${tab === 'folders' && !searchResults ? 'active' : ''}`}
            onClick={() => {
              setQuery('');
              setTab('folders');
            }}
          >
            <Folder size={14} /> 文件夹
          </button>
          <button
            className={`nav-pill ${tab === 'history' && !searchResults ? 'active' : ''}`}
            onClick={() => {
              setQuery('');
              setTab('history');
            }}
          >
            <Clock size={14} /> 历史
          </button>
          <button
            className={`nav-pill ${tab === 'vault' ? 'vault-active' : ''}`}
            onClick={() => {
              setQuery('');
              setTab('vault');
            }}
          >
            {status.vaultUnlocked ? <Unlock size={14} /> : <Lock size={14} />}
            保险箱
            {status.lockedCount > 0 && (
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10.5, opacity: 0.8 }}>
                {status.vaultUnlocked ? status.lockedCount : '•'}
              </span>
            )}
          </button>
        </nav>

        <div className="search-wrap">
          <Search size={14} className="search-icon" />
          <input
            ref={searchRef}
            className="search-input"
            placeholder="搜索片名、课程、剧集 (/)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              style={{
                position: 'absolute',
                right: 6,
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'none',
                border: 'none',
                color: 'var(--muted)',
              }}
            >
              <X size={13} />
            </button>
          )}
        </div>

        <button
          className="vault-chip"
          disabled={rescanning}
          onClick={async () => {
            if (rescanning) return;
            setRescanning(true);
            try {
              const r = await fetch('/api/rescan', { method: 'POST' });
              if (r.ok) {
                showToast('已触发片库扫描，正在更新内容...');
                setTimeout(async () => {
                  await refreshStatusAndHome();
                  if (tab === 'folders') {
                    const cur = crumbs[crumbs.length - 1];
                    await loadFolder(cur?.fsPath || null, crumbs);
                  }
                  setRescanning(false);
                }, 2800);
              } else {
                setRescanning(false);
              }
            } catch {
              setRescanning(false);
            }
          }}
          title="立即扫描硬盘新下载的电影和剧集"
        >
          <RefreshCw size={13} className={rescanning ? 'spin' : ''} />
          <span className="hide-mobile">{rescanning ? '扫描中' : '扫描新片'}</span>
        </button>

        {status.vaultUnlocked ? (
          <button className="vault-chip unlocked" onClick={handleQuickLockVault} title="点击立即上锁">
            <Shield size={13} />
            <span style={{ fontFamily: 'var(--font-mono)' }}>{remainingText}</span>
            <span>上锁</span>
          </button>
        ) : (
          <button className="vault-chip" onClick={() => setTab('vault')}>
            <Lock size={13} />
            <span>已锁定</span>
          </button>
        )}

        <button
          className="vault-chip"
          onClick={() => setShowAcctModal((v) => !v)}
          title="账号与访问密码设置"
        >
          <User size={13} />
          <span>{auth.username || 'admin'}</span>
        </button>
      </header>

      {showAcctModal && (
        <div
          style={{
            background: 'var(--bg-elev)',
            borderBottom: '1px solid var(--line-strong)',
            padding: '10px 20px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <form onSubmit={handleChangeAccountPassword} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>修改访问密码 ({auth.username})：</span>
            <input
              type="password"
              placeholder="当前密码"
              value={curPwd}
              onChange={(e) => setCurPwd(e.target.value)}
              className="search-input"
              style={{ width: 140, paddingLeft: 10 }}
            />
            <input
              type="password"
              placeholder="新密码（至少4位）"
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              className="search-input"
              style={{ width: 160, paddingLeft: 10 }}
            />
            <button type="submit" className="btn-primary" style={{ height: 32, fontSize: 12 }}>
              保存
            </button>
          </form>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="mini-btn locked" onClick={handleLogout}>
              <LogOut size={13} /> 退出登录
            </button>
            <button className="mini-btn" onClick={() => setShowAcctModal(false)}>
              收起
            </button>
          </div>
        </div>
      )}

      <main className="main-content">
        {/* Search view overrides active tab */}
        {searchResults !== null ? (
          <section>
            <div className="section-head">
              <h2 className="section-title">
                搜索结果: “{query}”
                <span className="section-count">{searchResults.length} 项</span>
              </h2>
              <button className="mini-btn" onClick={() => setQuery('')}>
                清除搜索
              </button>
            </div>
            {searchResults.length === 0 ? (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--muted)' }}>
                没有找到匹配的公开媒体
              </div>
            ) : (
              <div className="folder-table">
                {searchResults.map((it) => (
                  <div key={it.id} className="folder-row">
                    <div style={{ color: it.isFolder ? 'var(--amber)' : 'var(--muted)', display: 'grid', placeItems: 'center' }}>
                      {it.isFolder ? <Folder size={17} /> : <Film size={16} />}
                    </div>
                    <div
                      className="folder-name"
                      onClick={() => {
                        if (it.isFolder) {
                          setQuery('');
                          setTab('folders');
                          if (it.fsPath || it.path) {
                            loadFolder(it.fsPath || it.path, [{ fsPath: it.fsPath || it.path, name: it.name }]);
                          } else {
                            loadFolder(null, []);
                          }
                        } else {
                          setPlayingItem(it);
                        }
                      }}
                    >
                      {it.name}
                    </div>
                    <div className="mono-cell hide-mobile">{it.badges.slice(0, 3).join(' · ') || '-'}</div>
                    <div className="mono-cell hide-mobile">{fmtBytes(it.sizeBytes)}</div>
                    <div className="mono-cell">{fmtDuration(it.runtimeSec)}</div>
                    <div className="row-actions">
                      {!it.isFolder && (
                        <button className="mini-btn play" onClick={() => setPlayingItem(it)}>
                          <Play size={12} /> 播放
                        </button>
                      )}
                      <button
                        className={`mini-btn ${it.locked ? 'locked' : ''}`}
                        onClick={() => (it.locked ? handleUnlockItem(it) : handleLockItem(it))}
                        title={it.locked ? '移出保险箱' : '移入保险箱'}
                      >
                        {it.locked ? <Unlock size={12} /> : <Lock size={12} />}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : tab === 'history' ? (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="section-head">
              <h2 className="section-title">
                <Clock size={15} color="var(--amber)" /> 播放历史
                <span className="section-count">{historyItems.length} 条</span>
              </h2>
              {historyItems.length > 0 && (
                <button
                  className="mini-btn locked"
                  onClick={async () => {
                    await fetch('/api/history', { method: 'DELETE' });
                    setHistoryItems([]);
                    showToast('已清空播放历史');
                  }}
                >
                  <Trash2 size={12} /> 清空历史
                </button>
              )}
            </div>

            {historyLoading ? (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--muted)' }}>加载历史中...</div>
            ) : historyItems.length === 0 ? (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--muted)' }}>暂无播放记录</div>
            ) : (
              <div className="folder-table">
                {historyItems.map((it) => {
                  const pos = it.positionSec || it.resumeSec || 0;
                  const pct = it.runtimeSec ? Math.min(100, Math.round((pos / it.runtimeSec) * 100)) : 0;
                  const dt = it.playedAt ? new Date(it.playedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
                  return (
                    <div key={it.id} className="folder-row">
                      <div style={{ color: 'var(--amber)', display: 'grid', placeItems: 'center' }}>
                        <Clock size={15} />
                      </div>
                      <div
                        className="folder-name"
                        onClick={() => {
                          setPlayStartAt(pos > 5 ? pos : null);
                          setPlayingItem(it);
                        }}
                        title={it.path || it.name}
                      >
                        <div>{it.name}</div>
                        <div className="mono-cell" style={{ fontSize: 10.5 }}>
                          {pos > 0 ? `上次看到 ${fmtTimecode(pos)} (${pct}%)` : '刚开始'} · {dt}
                        </div>
                      </div>
                      <div className="mono-cell hide-mobile">{(it.badges || []).slice(0, 3).join(' · ') || '-'}</div>
                      <div className="mono-cell hide-mobile">{fmtBytes(it.sizeBytes)}</div>
                      <div className="mono-cell">{fmtDuration(it.runtimeSec)}</div>
                      <div className="row-actions">
                        <button
                          className="mini-btn play"
                          onClick={() => {
                            setPlayStartAt(pos > 5 ? pos : null);
                            setPlayingItem(it);
                          }}
                        >
                          <Play size={12} /> 续播
                        </button>
                        <button
                          className="mini-btn"
                          onClick={async () => {
                            await fetch(`/api/history/${it.id}`, { method: 'DELETE' });
                            setHistoryItems((prev) => prev.filter((x) => x.id !== it.id));
                          }}
                          title="删除此条记录"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : tab === 'vault' ? (
          <VaultPanel
            status={status}
            onStatusChange={refreshStatusAndHome}
            onPlay={(it) => setPlayingItem(it)}
            onOpenFolder={(it) => {
              setTab('folders');
              const fp = it.fsPath || it.path;
              if (fp) loadFolder(fp, [{ fsPath: fp, name: it.name }]);
              else loadFolder(null, []);
            }}
            onUnlockItem={handleUnlockItem}
            showToast={showToast}
          />
        ) : tab === 'folders' ? (
          <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="breadcrumbs">
              <button className="crumb-btn" onClick={() => loadFolder(null, [])}>
                所有媒体库
              </button>
              {crumbs.map((c, idx) => (
                <React.Fragment key={c.fsPath || c.name}>
                  <ChevronRight size={13} color="var(--muted)" />
                  <button
                    className={`crumb-btn ${idx === crumbs.length - 1 ? 'active' : ''}`}
                    onClick={() => loadFolder(c.fsPath, crumbs.slice(0, idx + 1))}
                  >
                    {c.name}
                  </button>
                </React.Fragment>
              ))}
            </div>

            {folderLoading ? (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--muted)' }}>读取目录中...</div>
            ) : folderItems.length === 0 ? (
              <div style={{ padding: 36, textAlign: 'center', color: 'var(--muted)' }}>此目录为空</div>
            ) : (
              <div className="folder-table">
                {folderItems.map((it) => (
                  <div key={it.fsPath || it.id} className="folder-row">
                    <div style={{ color: it.isFolder ? 'var(--amber)' : 'var(--muted)', display: 'grid', placeItems: 'center' }}>
                      {it.isFolder ? <Folder size={17} /> : <Film size={16} />}
                    </div>
                    <div
                      className="folder-name"
                      onClick={() => {
                        if (it.isFolder) {
                          loadFolder(it.fsPath, [...crumbs, { fsPath: it.fsPath, name: it.name }]);
                        } else if (it.id) {
                          setPlayingItem(it);
                        } else {
                          showToast('该文件尚未扫进片库，请稍后刷新');
                        }
                      }}
                      title={it.path || it.name}
                    >
                      {it.name}
                    </div>
                    <div className="mono-cell hide-mobile">{(it.badges || []).slice(0, 3).join(' · ') || '-'}</div>
                    <div className="mono-cell hide-mobile">{it.isFolder ? '目录' : fmtBytes(it.sizeBytes)}</div>
                    <div className="mono-cell">{it.isFolder ? '-' : fmtDuration(it.runtimeSec)}</div>
                    <div className="row-actions">
                      {!it.isFolder && it.id && (
                        <button className="mini-btn play" onClick={() => setPlayingItem(it)}>
                          <Play size={12} /> 播放
                        </button>
                      )}
                      {it.type !== 'CollectionFolder' && (
                        <button
                          className={`mini-btn ${it.locked ? 'locked' : ''}`}
                          onClick={() => (it.locked ? handleUnlockItem(it) : handleLockItem(it))}
                          title={it.locked ? '移出保险箱' : '移入保险箱（隐藏并加密）'}
                        >
                          {it.locked ? <Unlock size={12} /> : <Lock size={12} />}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : (
          /* Cinema View */
          <>
            {hero && (
              <section className="hero">
                {(hero.backdropUrl || hero.posterUrl) && (
                  <div
                    className="hero-bg"
                    style={{ backgroundImage: `url("${hero.backdropUrl || hero.posterUrl}")` }}
                  />
                )}
                <div className="hero-scrim" />
                <div className="hero-body">
                  <div className="hero-kicker">
                    <span>FEATURED SCREENING</span>
                    {hero.year && <span>· {hero.year}</span>}
                    {hero.rating && <span>· ★ {hero.rating}</span>}
                  </div>
                  <h1 className="hero-title">{hero.name}</h1>
                  <div className="hero-meta">
                    {hero.badges.slice(0, 5).map((b, i) => (
                      <span key={b} className={`badge ${i === 0 ? 'accent' : ''}`}>
                        {b}
                      </span>
                    ))}
                    {hero.runtimeSec > 0 && <span className="badge">{fmtDuration(hero.runtimeSec)}</span>}
                    {hero.sizeBytes > 0 && <span className="badge">{fmtBytes(hero.sizeBytes)}</span>}
                  </div>
                  {hero.overview && <p className="hero-overview">{hero.overview}</p>}
                  <div className="hero-actions">
                    <button className="btn-primary" onClick={() => setPlayingItem(hero)}>
                      <Play size={15} fill="#090a0d" />
                      {hero.resumeSec > 10 ? `继续播放 (${fmtDuration(hero.resumeSec)})` : '立即播放'}
                    </button>
                    <button className="btn-ghost" onClick={() => setDrawerItem(hero)}>
                      <Info size={14} /> 详情
                    </button>
                    <button
                      className="btn-ghost"
                      onClick={() => handleLockItem(hero)}
                      title="移入保险箱"
                    >
                      <Lock size={14} />
                    </button>
                  </div>
                </div>
                <div className="hero-dots">
                  {home.featured.map((f, idx) => (
                    <button
                      key={f.id}
                      className={`hero-dot ${idx === heroIdx % home.featured.length ? 'active' : ''}`}
                      onClick={() => setHeroIdx(idx)}
                      aria-label={f.name}
                    />
                  ))}
                </div>
              </section>
            )}

            {home.resume?.length > 0 && (
              <section>
                <div className="section-head">
                  <h2 className="section-title">
                    <Clock size={15} color="var(--amber)" /> 继续观看
                    <span className="section-count">{home.resume.length}</span>
                  </h2>
                </div>
                <div className="resume-grid">
                  {home.resume.map((it) => {
                    const pct = it.runtimeSec ? Math.min(100, Math.round((it.resumeSec / it.runtimeSec) * 100)) : 0;
                    return (
                      <div key={it.id} className="resume-card" onClick={() => setPlayingItem(it)}>
                        <div className="resume-card-thumb">
                          {(it.backdropUrl || it.posterUrl) && (
                            <img src={it.backdropUrl || it.posterUrl} alt={it.name} loading="lazy" />
                          )}
                          <div className="progress-track">
                            <div className="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <div className="resume-card-body">
                          <div className="poster-name">{it.name}</div>
                          <div className="poster-sub">
                            <span>已看 {pct}%</span>
                            <span>{fmtDuration(Math.max(0, it.runtimeSec - it.resumeSec))} 剩余</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {home.series?.length > 0 && (
              <section>
                <div className="section-head">
                  <h2 className="section-title">
                    剧集系列
                    <span className="section-count">{home.series.length} 部（自动聚合分季与剧集）</span>
                  </h2>
                </div>
                <div className="poster-grid">
                  {home.series.map((sr) => (
                    <div
                      key={sr.id}
                      className="poster-card"
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        setActiveSeries(sr);
                        setActiveSeasonIdx(0);
                      }}
                    >
                      <div className="poster-thumb">
                        {sr.posterUrl ? (
                          <img src={sr.posterUrl} alt={sr.name} loading="lazy" />
                        ) : (
                          <div className="poster-placeholder">
                            <span className="badge accent">SERIES</span>
                            <div className="poster-placeholder-title">{sr.name}</div>
                            <span className="mono-cell">{sr.episodeCount} 集</span>
                          </div>
                        )}
                        <span className="top-res-tag">{sr.episodeCount} 集</span>
                        <div className="poster-overlay">
                          <button className="circle-btn" aria-label="选集">
                            <Play size={18} fill="#090a0d" />
                          </button>
                        </div>
                      </div>
                      <div className="poster-info">
                        <div className="poster-name" title={sr.name}>
                          {sr.name}
                        </div>
                        <div className="poster-sub">
                          <span>{sr.year || '剧集'}</span>
                          <span>
                            {sr.seasonCount} 组 · {sr.episodeCount} 集
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section>
              <div className="section-head">
                <h2 className="section-title">
                  精选影片
                  <span className="section-count">
                    {home.cinema.length} 部（共索引 {home.totalPublicCount} 个视频，课程可进「文件夹」查看）
                  </span>
                </h2>
                <button className="mini-btn" onClick={() => setTab('folders')}>
                  <Folder size={13} /> 按文件夹浏览全部
                </button>
              </div>

              {loading ? (
                <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>正在加载片库...</div>
              ) : home.cinema.length === 0 ? (
                <div style={{ padding: 40, textAlign: 'center', color: 'var(--muted)' }}>
                  暂无影片，请点「文件夹」查看或往 Jellyfin 媒体库放入视频
                </div>
              ) : (
                <div className="poster-grid">
                  {home.cinema.map((it) => {
                    const pct =
                      it.runtimeSec && it.resumeSec
                        ? Math.min(100, Math.round((it.resumeSec / it.runtimeSec) * 100))
                        : 0;
                    return (
                      <div key={it.id} className="poster-card">
                        <div className="poster-thumb">
                          {it.posterUrl ? (
                            <img src={it.posterUrl} alt={it.name} loading="lazy" />
                          ) : (
                            <div className="poster-placeholder">
                              <span className="badge">{it.badges[0] || 'VIDEO'}</span>
                              <div className="poster-placeholder-title">{it.name}</div>
                              <span className="mono-cell">{fmtBytes(it.sizeBytes)}</span>
                            </div>
                          )}

                          {it.badges[0] && it.posterUrl && <span className="top-res-tag">{it.badges[0]}</span>}

                          <button
                            className={`lock-corner-btn ${it.locked ? 'is-locked' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              it.locked ? handleUnlockItem(it) : handleLockItem(it);
                            }}
                            title={it.locked ? '移出保险箱' : '移入保险箱'}
                          >
                            {it.locked ? <Unlock size={13} /> : <Lock size={13} />}
                          </button>

                          <div className="poster-overlay" onClick={() => setPlayingItem(it)}>
                            <button className="circle-btn" aria-label="播放">
                              <Play size={18} fill="#090a0d" />
                            </button>
                          </div>

                          {pct > 0 && (
                            <div className="progress-track">
                              <div className="progress-fill" style={{ width: `${pct}%` }} />
                            </div>
                          )}
                        </div>
                        <div className="poster-info" onClick={() => setDrawerItem(it)}>
                          <div className="poster-name" title={it.name}>
                            {it.name}
                          </div>
                          <div className="poster-sub">
                            <span>
                              {it.year || (it.sizeBytes ? fmtBytes(it.sizeBytes) : '-')}
                              {it.rating ? ` · ★ ${it.rating}` : ''}
                            </span>
                            <span>{fmtDuration(it.runtimeSec)}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </main>

      {/* Series Episode Drawer */}
      {activeSeries && (
        <div className="drawer-backdrop" onClick={() => setActiveSeries(null)}>
          <div className="drawer-panel" style={{ width: 540 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="mono-cell">SERIES · {activeSeries.episodeCount} EPISODES</span>
              <button className="mini-btn" onClick={() => setActiveSeries(null)}>
                <X size={14} /> 关闭
              </button>
            </div>

            <div style={{ display: 'flex', gap: 14, alignItems: 'flex-start' }}>
              {activeSeries.posterUrl && (
                <img
                  src={activeSeries.posterUrl}
                  alt={activeSeries.name}
                  style={{ width: 92, borderRadius: 8, aspectRatio: '2/3', objectFit: 'cover', flexShrink: 0 }}
                />
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 26, lineHeight: 1.15 }}>
                  {activeSeries.name}
                </h2>
                <div className="hero-meta">
                  {activeSeries.year && <span className="badge accent">{activeSeries.year}</span>}
                  <span className="badge">{activeSeries.seasonCount} 组</span>
                  <span className="badge">共 {activeSeries.episodeCount} 集</span>
                </div>
                {activeSeries.overview && (
                  <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.55, color: '#c4c8d1' }}>
                    {activeSeries.overview}
                  </p>
                )}
              </div>
            </div>

            <div className="nav-pills" style={{ overflowX: 'auto' }}>
              {activeSeries.seasons.map((s, idx) => (
                <button
                  key={`${s.seasonNum}-${s.label}`}
                  className={`nav-pill ${idx === activeSeasonIdx ? 'active' : ''}`}
                  onClick={() => setActiveSeasonIdx(idx)}
                >
                  {s.label} ({s.episodes.length})
                </button>
              ))}
            </div>

            <div className="folder-table" style={{ overflowY: 'auto', maxHeight: '60vh' }}>
              {(activeSeries.seasons[activeSeasonIdx]?.episodes || []).map((ep) => {
                const pct =
                  ep.runtimeSec && ep.resumeSec
                    ? Math.min(100, Math.round((ep.resumeSec / ep.runtimeSec) * 100))
                    : 0;
                return (
                  <div
                    key={ep.id}
                    className="folder-row"
                    style={{ gridTemplateColumns: '64px minmax(0,1fr) 74px 70px' }}
                  >
                    <span className="badge accent" style={{ textAlign: 'center' }}>
                      {ep.epLabel}
                    </span>
                    <div
                      className="folder-name"
                      onClick={() => {
                        setActiveSeries(null);
                        setPlayingItem(ep);
                      }}
                      title={ep.path}
                    >
                      <div>{ep.name}</div>
                      <div className="mono-cell" style={{ fontSize: 10.5 }}>
                        {ep.badges.slice(0, 3).join(' · ')} · {fmtBytes(ep.sizeBytes)}
                        {pct > 0 ? ` · 已看 ${pct}%` : ''}
                      </div>
                    </div>
                    <div className="mono-cell">{fmtDuration(ep.runtimeSec)}</div>
                    <div className="row-actions">
                      <button
                        className="mini-btn play"
                        onClick={() => {
                          setActiveSeries(null);
                          setPlayingItem(ep);
                        }}
                      >
                        <Play size={12} /> 播
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Detail Drawer */}
      {drawerItem && (
        <div className="drawer-backdrop" onClick={() => setDrawerItem(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="mono-cell">MEDIA INFO</span>
              <button className="mini-btn" onClick={() => setDrawerItem(null)}>
                <X size={14} /> 关闭
              </button>
            </div>
            {drawerItem.backdropUrl && (
              <img
                src={drawerItem.backdropUrl}
                alt={drawerItem.name}
                style={{ width: '100%', borderRadius: 10, aspectRatio: '16/9', objectFit: 'cover' }}
              />
            )}
            <h2 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 28 }}>{drawerItem.name}</h2>
            <div className="hero-meta">
              {drawerItem.year && <span className="badge accent">{drawerItem.year}</span>}
              {drawerItem.rating && <span className="badge accent">★ {drawerItem.rating}</span>}
              {drawerItem.genres?.map((g) => (
                <span key={g} className="badge">
                  {g}
                </span>
              ))}
              {drawerItem.badges.map((b) => (
                <span key={b} className="badge">
                  {b}
                </span>
              ))}
              <span className="badge">{fmtBytes(drawerItem.sizeBytes)}</span>
              <span className="badge">{fmtDuration(drawerItem.runtimeSec)}</span>
            </div>
            {drawerItem.overview ? (
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6, color: '#c4c8d1' }}>{drawerItem.overview}</p>
            ) : (
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>
                暂无简介（通常是文件夹或散落剧集未按“剧名/Season 01”归类，可点下方刷新刮削）
              </p>
            )}
            {drawerItem.people?.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {drawerItem.people.map((p) => (
                  <span key={`${p.name}-${p.role}`} className="badge">
                    {p.name} · {p.role}
                  </span>
                ))}
              </div>
            )}
            {drawerBookmarks.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="mono-cell" style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <Bookmark size={12} color="var(--amber)" /> 时间点书签 ({drawerBookmarks.length})
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {drawerBookmarks.map((bm) => (
                    <div
                      key={bm.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 9px',
                        borderRadius: 7,
                        background: 'rgba(255,255,255,0.04)',
                        border: '1px solid var(--line)',
                        fontSize: 12,
                      }}
                    >
                      <button
                        onClick={() => {
                          const target = drawerItem;
                          setDrawerItem(null);
                          setPlayStartAt(bm.timeSec);
                          setPlayingItem(target);
                        }}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          textAlign: 'left',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          flex: 1,
                        }}
                      >
                        <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--amber)' }}>
                          {fmtTimecode(bm.timeSec)}
                        </span>
                        <span>{bm.note || '书签'}</span>
                      </button>
                      <button
                        onClick={async () => {
                          const r = await fetch(`/api/bookmarks/${drawerItem.id}/${bm.id}`, { method: 'DELETE' });
                          if (r.ok) {
                            const d = await r.json();
                            setDrawerBookmarks(d.bookmarks || []);
                          }
                        }}
                        style={{ background: 'none', border: 'none', color: 'var(--muted)' }}
                        title="删除书签"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {drawerItem.path && (
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 8,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid var(--line)',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: 'var(--muted)',
                  wordBreak: 'break-all',
                }}
              >
                {drawerItem.path}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, marginTop: 'auto', paddingTop: 10 }}>
              <button
                className="btn-primary"
                style={{ flex: 1, justifyContent: 'center' }}
                onClick={() => {
                  const target = drawerItem;
                  setDrawerItem(null);
                  setPlayingItem(target);
                }}
              >
                <Play size={15} fill="#090a0d" /> 立即播放
              </button>
              <button
                className="btn-ghost"
                onClick={async () => {
                  const r = await fetch(`/api/refresh-item/${drawerItem.id}`, { method: 'POST' });
                  if (r.ok) {
                    showToast('已触发重新抓取评分与简介，几秒后自动更新');
                    setTimeout(async () => {
                      await refreshStatusAndHome();
                      const d = await fetch(`/api/item/${drawerItem.id}`).then((x) => x.json());
                      if (d?.id) setDrawerItem(d);
                    }, 3000);
                  }
                }}
                title="重新抓取 TMDB 评分与简介"
              >
                <RefreshCw size={14} />
              </button>
              <button
                className="btn-ghost"
                onClick={() => (drawerItem.locked ? handleUnlockItem(drawerItem) : handleLockItem(drawerItem))}
              >
                {drawerItem.locked ? <Unlock size={14} /> : <Lock size={14} />}
                {drawerItem.locked ? '移出保险箱' : '移入保险箱'}
              </button>
            </div>
          </div>
        </div>
      )}

      {playingItem && (
        <PlayerModal
          item={playingItem}
          startAt={playStartAt}
          onClose={() => {
            setPlayingItem(null);
            setPlayStartAt(null);
          }}
          onProgressSaved={refreshStatusAndHome}
          onLockItem={handleLockItem}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
