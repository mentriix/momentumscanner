import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useRef, useState } from 'react';
import { api, useBridge } from '../ui/api';

const NAV = [
  { href: '/', label: 'Scanner' },
  { href: '/backtest/', label: 'Backtest' },
  { href: '/edge/', label: 'Edge' },
  { href: '/settings/', label: 'Data' },
];

/** App chrome: title bar, navigation, theme toggle, and the no-engine banner. */
export default function Shell({ title, children, right }) {
  const router = useRouter();
  const [dark, setDark] = useState(true);
  const [info, setInfo] = useState(null);
  const [maximized, setMaximized] = useState(false);
  const [controls, setControls] = useState(false);
  const bridge = useBridge();

  useEffect(() => {
    const saved = localStorage.getItem('theme');
    const isDark = saved ? saved === 'dark' : true;
    setDark(isDark);
    document.documentElement.classList.toggle('light', !isDark);
    api.setTheme(isDark ? 'dark' : 'light');

    api
      .info()
      .then((i) => {
        setInfo(i);
        if (i?.titleBarHeight) document.documentElement.classList.add('framed');
      })
      .catch(() => {});
  }, []);

  /**
   * Whether this build hosts its own window buttons.
   *
   * Read after mount rather than during render: the exported HTML is produced
   * with no bridge, and deciding differently on the first client render is a
   * hydration mismatch. The header's reserve comes from the preload's CSS, so
   * the space is already there and nothing shifts when they appear.
   */
  useEffect(() => {
    setControls(typeof window !== 'undefined' && Boolean(window.scanner) && window.scanner.platform !== 'darwin');
    api.isMaximized().then(setMaximized).catch(() => {});
    return api.onWindowState((s) => setMaximized(Boolean(s?.maximized)));
  }, []);

  const fadeTimer = useRef(null);
  const swap = useRef(null);

  function toggleTheme() {
    const root = document.documentElement;
    const next = !dark;
    const name = next ? 'dark' : 'light';

    const apply = () => {
      root.classList.toggle('light', !next);
      setDark(next);
      localStorage.setItem('theme', name);
    };

    // Every window button is page content now, so the whole swap is one
    // animation; the main process only needs the window's pre-paint colour,
    // which nothing can see while this runs.
    api.setTheme(name);

    // One compositor-driven cross-fade of the whole document beats transitioning
    // a property on every element — see the note in globals.css.
    if (typeof document.startViewTransition === 'function') {
      root.classList.add('theme-swap');
      const vt = document.startViewTransition(apply);
      swap.current = vt;
      // Toggling again mid-fade skips this transition and starts another; only
      // the one still running may lift the suspension.
      vt.finished.finally(() => {
        if (swap.current === vt) root.classList.remove('theme-swap');
      });
      return;
    }

    root.classList.add('theming');
    clearTimeout(fadeTimer.current);
    fadeTimer.current = setTimeout(() => root.classList.remove('theming'), 300);
    apply();
  }

  const path = router.pathname === '/' ? '/' : `${router.pathname.replace(/\/$/, '')}/`;

  return (
    <>
      <Head>
        <title>{title ? `${title} · MBreakOut` : 'MBreakOut'}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
      </Head>

      {/*
        The header IS the title bar. `drag` makes the strip move the window;
        every interactive child opts back out with `nodrag`, otherwise the
        buttons would only drag instead of clicking.
      */}
      <header className="hdr drag">
        <div className="container hdr-in">
          <div className="brand">
            {/* Same arrow as the app icon, minus the badge — see public/favicon.svg */}
            <svg width="20" height="20" viewBox="0 0 64 64" fill="none" aria-hidden>
              <path
                d="M13 45 L25 33 L34 40 L45 24"
                stroke="var(--accent)"
                strokeWidth="7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M51 15.5 L50.75 28.12 L39.25 20.12 Z"
                fill="var(--accent)"
                stroke="var(--accent)"
                strokeWidth="3"
                strokeLinejoin="round"
              />
            </svg>
            <span className="name">MBreakOut</span>
          </div>

          <nav className="nodrag">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className={`nav ${path === n.href ? 'on' : ''}`}>
                {n.label}
              </Link>
            ))}
          </nav>

          <div className="right nodrag">
            {right}
            <button className="icon" onClick={toggleTheme} title={dark ? 'Light mode' : 'Dark mode'}>
              {dark ? <Sun /> : <Moon />}
            </button>
          </div>
        </div>

        {/*
          The window buttons are part of the page, not the OS. Windows can
          composite its own strip here instead, but that strip repaints on a
          different schedule from the page and so cannot be held in step through
          a theme cross-fade — see the note in electron/main.js.
        */}
        {controls && (
          <div className="wc nodrag">
            <button className="wcb" onClick={() => api.win('minimize')} title="Minimise" aria-label="Minimise">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
              </svg>
            </button>
            <button
              className="wcb"
              onClick={() => api.win('maximize')}
              title={maximized ? 'Restore' : 'Maximise'}
              aria-label={maximized ? 'Restore' : 'Maximise'}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
                {maximized ? (
                  <>
                    <path d="M2.5 0.5h7v7h-2" stroke="currentColor" strokeWidth="1" />
                    <rect x="0.5" y="2.5" width="7" height="7" stroke="currentColor" strokeWidth="1" />
                  </>
                ) : (
                  <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" />
                )}
              </svg>
            </button>
            <button className="wcb close" onClick={() => api.win('close')} title="Close" aria-label="Close">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" strokeWidth="1" />
              </svg>
            </button>
          </div>
        )}
      </header>

      <main className="container body">
        {bridge === false && (
          <div className="banner warn">
            Running in a plain browser — the analysis engine is not attached. Launch the desktop app with{' '}
            <code>npm run app:dev</code> to use it.
          </div>
        )}
        {children}
      </main>

      <footer className="ftr">
        <div className="container ftr-in">
          <span>{buildLabel(info)}</span>
          <span>Educational tool. Backtested results are not a forecast and nothing here is financial advice.</span>
        </div>
      </footer>

      <style jsx>{`
        .hdr {
          height: var(--hh);
          position: sticky;
          top: 0;
          z-index: 50;
          display: flex;
          align-items: center;
          /* Opaque while it doubles as the title bar: a translucent strip would
             let the page show through the area the OS paints its buttons on. */
          background: var(--bg);
          border-bottom: 1px solid var(--b1);
          padding-left: var(--wc-left, 0px);
          padding-right: var(--wc-right, 0px);
        }
        .hdr-in {
          display: flex;
          align-items: center;
          gap: 26px;
        }
        /* Pinned to the window's corner rather than laid out with the rest of
           the header, which is centred and capped at the container width. One
           pixel short of the header so its bottom rule runs the full width. */
        .wc {
          position: absolute;
          top: 0;
          right: 0;
          height: calc(var(--hh) - 1px);
          display: flex;
        }
        .wcb {
          width: 46px;
          height: 100%;
          display: flex;
          align-items: center;
          justify-content: center;
          background: transparent;
          border: 0;
          color: var(--fg-2);
          cursor: pointer;
          transition: background 0.12s, color 0.12s;
        }
        .wcb:hover {
          background: var(--s3);
          color: var(--fg);
        }
        .wcb:active {
          background: var(--s4);
        }
        /* Windows' own close-button red, which reads the same in both themes. */
        .wcb.close:hover {
          background: #c42b1c;
          color: #fff;
        }
        .wcb.close:active {
          background: #b7261a;
          color: #fff;
        }
        .brand {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .name {
          font-size: 0.85rem;
          font-weight: 650;
          letter-spacing: -0.01em;
        }
        nav {
          display: flex;
          gap: 2px;
        }
        :global(.nav) {
          padding: 5px 11px;
          border-radius: var(--radius);
          font-size: 0.81rem;
          font-weight: 500;
          color: var(--fg-3);
          transition: color 0.14s, background 0.14s;
        }
        :global(.nav:hover) {
          color: var(--fg-2);
          background: var(--s2);
        }
        :global(.nav.on) {
          color: var(--fg);
          background: var(--s3);
          font-weight: 600;
        }
        .right {
          margin-left: auto;
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .icon {
          width: 30px;
          height: 30px;
          display: flex;
          align-items: center;
          justify-content: center;
          background: var(--s2);
          border: 1px solid var(--b1);
          border-radius: var(--radius);
          color: var(--fg-2);
          cursor: pointer;
          transition: all 0.14s;
        }
        .icon:hover {
          background: var(--s3);
          color: var(--fg);
        }
        .body {
          padding: 18px 20px 50px;
          min-height: calc(100vh - var(--hh) - 46px);
        }
        .ftr {
          border-top: 1px solid var(--b1);
          padding: 12px 0;
        }
        .ftr-in {
          display: flex;
          justify-content: space-between;
          gap: 16px;
          font-size: 0.68rem;
          color: var(--fg-3);
        }
        code {
          font-family: var(--font-mono);
          background: rgba(255, 255, 255, 0.07);
          padding: 1px 5px;
          border-radius: 3px;
        }
      `}</style>
    </>
  );
}

function buildLabel(info) {
  if (!info) return 'Local data store';
  return `Local data store · v${info.version}${info.dev ? ' · dev' : ''}`;
}

function Sun() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  );
}

function Moon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}
