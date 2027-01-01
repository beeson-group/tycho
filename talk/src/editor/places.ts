import { refuseFiles } from '../refuse-files.ts';
import { reserve, reserveSlide } from './shell/places.ts';

if ((document.currentScript as HTMLScriptElement | null)?.dataset.role === 'viewer') document.documentElement.classList.add('beeson-viewer');
reserve();
refuseFiles();
window.BeesonPlaces = reserveSlide;
