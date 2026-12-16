import { registerRootComponent } from 'expo';

// Logger first: importing it writes the js_entry boot record and installs
// global error handlers before App (and anything it pulls in) is evaluated.
// Native modules are not loaded here; see src/platform/nativeAdapters.ts.
import { logDebug } from './src/platform/logger';
import App from './App';

logDebug('info', 'boot', 'app_import_ok');
registerRootComponent(App);
logDebug('info', 'boot', 'root_registered');
