import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { CallPage, ChatPage } from './Chat.js';
import { Console } from './Console.js';
import './styles.css';
const [, kind, token] = location.pathname.split('/');
createRoot(document.getElementById('root')!).render(<StrictMode>{kind === 'c' && token ? <ChatPage token={token} /> : kind === 'call' && token ? <CallPage token={token} /> : <Console />}</StrictMode>);
