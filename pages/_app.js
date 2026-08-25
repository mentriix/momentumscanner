import { Inter, JetBrains_Mono } from 'next/font/google';
import '../styles/globals.css';

// Self-hosted at build time, so the packaged app never reaches out to Google.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const mono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono-jb',
  display: 'swap',
  weight: ['400', '500', '600'],
});

export default function App({ Component, pageProps }) {
  return (
    <div className={`${inter.variable} ${mono.variable}`}>
      <Component {...pageProps} />
    </div>
  );
}
