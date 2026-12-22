/* Entry of the eBag panel: defines the element Home Assistant opens (see `panel.py`).
 * The address of this file carries a fingerprint of all the panel's files; the rest is
 * loaded from the same folder and always checked for changes (see `FrontendFilesView`). */

import { EbagApp } from "./app.js";

customElements.define("ebag-scanner", EbagApp);
