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

      {/*
        Everything below the header scrolls together inside this one region.
        The header is not in it, so it spans the whole window rather than
        stopping short of a reserved scrollbar column — which is what puts the
        close button in the actual corner. See the note in globals.css.
      */}
      <div className="scroller">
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
      </div>

      <style jsx>{`
        .hdr {
          height: var(--hh);
          flex: 0 0 auto;
          z-index: 50;
          display: flex;
          align-items: center;
          /* The containing block for the window buttons, which are positioned
             against the header's own edges rather than the viewport's. */
          position: relative;
          /* Opaque because this strip is the title bar: the content scrolling
             underneath must not show through it. */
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
        /* Two things are true at once here, and they pull in opposite
           directions. The corner has to stay a target: with the window
           maximised, throwing the pointer at the top right and clicking closes
           the app without aiming, because the button runs into the very last
           pixel — an edge is an infinitely tall target, which is the whole
           reason OS chrome puts Close there. But a bare full-bleed cell reads
           as OS chrome, and next to the theme toggle's pill it looked like two
           unrelated pieces of UI met at the corner.

           So the button keeps its full-height box out to the edge and only the
           *pill* is inset, drawn by ::before. It floats; the hit area does
           not. */
        .wcb {
          position: relative;
          width: 40px;
          height: 100%;
          display: grid;
          place-items: center;
          padding: 0;
          background: transparent;
          border: 0;
          color: var(--fg-2);
          cursor: pointer;
          transition: color 0.14s;
        }
        .wcb::before {
          content: '';
          position: absolute;
          left: 4px;
          right: 4px;
          /* 30px, matching the theme toggle beside it. */
          top: calc(50% - 15px);
          height: 30px;
          border-radius: var(--radius);
          /* At rest the pill is the header it sits on — only the glyph shows.
             The transparent border is not decoration: it holds the box metrics
             so nothing shifts by a pixel when the hover border appears. */
          background: transparent;
          border: 1px solid transparent;
          transition: background 0.14s, border-color 0.14s;
        }
        /* The pill is a positioned pseudo-element, so it paints over in-flow
           content; the glyph has to be positioned too to stay on top of it. */
        .wcb > svg {
          position: relative;
        }
        /* Close is wider so its box reaches the corner, while its pill keeps a
           margin from the window edge to match the gaps between the others.
           The padding matters: place-items centres the glyph in the content
           box, so without it the X sits at 24 while its pill is centred on 20 —
           off by 4px, which is plainly visible at this size. */
        .wcb.close {
          width: 48px;
          padding-right: 8px;
        }
        .wcb.close::before {
          right: 12px;
        }
        .wcb:hover {
          color: var(--fg);
        }
        .wcb:hover::before {
          background: var(--s3);
          border-color: var(--b2);
        }
        .wcb:active::before {
          background: var(--s4);
        }
        /* Windows' own close-button red, which reads the same in both themes. */
        .wcb.close:hover {
          color: #fff;
        }
        .wcb.close:hover::before {
          background: #c42b1c;
          border-color: #c42b1c;
        }
        .wcb.close:active::before {
          background: #b7261a;
          border-color: #b7261a;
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
        .scroller {
          flex: 1;
          /* Without this a flex child refuses to shrink below its content and
             the region never scrolls — it just grows the window instead. */
          min-height: 0;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
        }
        .body {
          padding: 18px 20px 50px;
          /* Grows to push the footer to the bottom on short pages. This used to
             be a min-height of 100vh less the header and footer, which had to be
             kept in step with both by hand. */
          flex: 1 0 auto;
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
