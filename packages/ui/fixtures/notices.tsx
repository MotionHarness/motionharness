import {createRoot} from 'react-dom/client';
import {NoticeStory} from './notice-story.js';
import '@motionharness/ui/styles.css';

createRoot(document.getElementById('root')!).render(<main><NoticeStory theme="light"/><NoticeStory theme="dark"/><NoticeStory theme="light" compact/><NoticeStory theme="dark" compact/></main>);
