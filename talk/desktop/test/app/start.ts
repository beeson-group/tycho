import { isExportBrowser, startExportBrowser } from '../../export-browser.ts';

if (isExportBrowser()) startExportBrowser();
else await import('./main.ts');
