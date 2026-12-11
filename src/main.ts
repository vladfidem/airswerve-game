import './styles/main.css';
import { AppController } from './ui/AppController';

const stageEl = document.getElementById('arena-stage');
const calloutEl = document.getElementById('callout-layer');
const uiRoot = document.getElementById('ui-root');

if (stageEl && calloutEl && uiRoot) {
  const app = new AppController(stageEl, calloutEl, uiRoot);
  void app.init();
}
