import { Inter } from 'next/font/google';
import { JetBrains_Mono } from 'next/font/google';
import '../styles/globals.css';

// Optimised font loading — no runtime Google Fonts request, fonts are
// inlined/self-hosted automatically by Next.js at build time.
const inter = Inter({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap',
});

const mono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
  weight: ['400', '500', '600'],
});

export default function App({ Component, pageProps }) {
  return (
    <main className={`${inter.variable} ${mono.variable}`}>
      <Component {...pageProps} />
    </main>
  );
}
