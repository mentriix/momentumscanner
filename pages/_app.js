import { Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';
import '../styles/globals.css';

// Self-hosted at build time, so the packaged app never reaches out to Google.
const sans = Plus_Jakarta_Sans({ subsets: ['latin'], display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], display: 'swap', weight: ['400', '500', '600', '700'] });

export default function App({ Component, pageProps }) {
  return (
    <>
      {/*
        The faces have to be declared on :root, not on a wrapper element.

        next/font returns a class carrying the variables and the obvious move is
        to put it on a <div> around the app — which silently breaks every piece
        of text on the page. `body` is an *ancestor* of that div, so when the
        sheet resolves `font-family: var(--font-sans)` there the face variable is
        out of scope; the declaration is invalid at computed-value time, and
        font-family falls back to its initial value. That value is the browser's
        serif, so the whole UI rendered in Times New Roman while `.mono` — which
        does sit inside the div — looked right, which is what made it easy to
        miss. Both faces also carry a real fallback inside the var() in
        globals.css, so a future break degrades to Segoe UI instead of serif.
      */}
      <style jsx global>{`
        :root {
          --font-sans-face: ${sans.style.fontFamily};
          --font-mono-face: ${mono.style.fontFamily};
        }
      `}</style>
      <Component {...pageProps} />
    </>
  );
}
