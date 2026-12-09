/**
 * Registers the chat card renderers of enabled extensions and keeps them in
 * step with the extension list (see `$lib/extensionPresenters`). Imported for
 * its side effect by `PresentSegment.svelte`; runs for the app's lifetime.
 *
 * @module
 */

import { syncExtensionPresenters } from "$lib/extensionPresenters";
import { extensions } from "$lib/extensionStore";
import { resolveIcon } from "$lib/iconRegistry";

syncExtensionPresenters(extensions.subscribe, resolveIcon);
