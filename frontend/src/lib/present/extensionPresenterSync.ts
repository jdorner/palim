/**
 * Registers the chat card renderers of enabled extensions and keeps them in
 * step with the extension list (see `$lib/present/extensionPresenters`). Imported for
 * its side effect by `PresentSegment.svelte`; runs for the app's lifetime.
 *
 * @module
 */

import { extensions } from "$lib/extensions/extensionStore";
import { syncExtensionPresenters } from "$lib/present/extensionPresenters";
import { resolveIcon } from "$lib/ui/iconRegistry";

syncExtensionPresenters(extensions.subscribe, resolveIcon);
