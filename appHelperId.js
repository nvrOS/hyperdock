'use strict';

// The dock's own launcher entries (Trash, Downloads, Recents, mounts, ...) are no apps:
// neither the apps-icon pile nor the launcher screen lists them. Pure, no gi:// imports.

const HELPER_SUFFIX = '-hyperdock.desktop';

export function isHelperId(id) {
  return typeof id === 'string' && id.endsWith(HELPER_SUFFIX);
}
