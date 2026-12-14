'use strict';

// const ExtensionUtils = imports.misc.extensionUtils;
// const Me = ExtensionUtils.getCurrentExtension();
// const { PrefKeys } = Me.imports.preferences.prefKeys;

import { PrefKeys } from './prefKeys.js';

export const schemaId = 'org.gnome.shell.extensions.hyperdock';

export const SettingsKeys = (patch) => {
  let settingsKeys = new PrefKeys(patch);
  settingsKeys.setKeys({
    // debug: {
    //   default_value: false,
    //   widget_type: 'switch',
    // },
    // 'debug-log': {
    //   default_value: false,
    //   widget_type: 'switch',
    // },
    'experimental-features': {
      default_value: false,
      widget_type: 'switch',
    },
    'debug-visual': {
      default_value: false,
      widget_type: 'switch',
    },
    'shrink-icons': {
      default_value: false,
      widget_type: 'switch',
    },
    'icon-size': {
      default_value: 0,
      widget_type: 'scale',
    },
    'animate-icons-unmute': {
      default_value: true,
      widget_type: 'switch',
      key_maps: {},
      test: { pointer: 'slide-through' },
    },
    'animate-icons': {
      default_value: true,
      widget_type: 'switch',
      key_maps: {},
      test: { pointer: 'slide-through' },
    },
    'open-app-animation': {
      default_value: false,
      widget_type: 'switch',
      key_maps: {},
      // test: { values: [0, 1] },
    },
    'launch-bounce-anywhere': {
      default_value: false,
      widget_type: 'switch',
    },
    'urgent-bounce': {
      default_value: false,
      widget_type: 'switch',
    },
    'minimize-to-icon': {
      default_value: false,
      widget_type: 'switch',
    },
    'minimize-effect': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1] },
    },
    'autohide-dash': {
      default_value: true,
      widget_type: 'switch',
      key_maps: {},
      test: { pointer: 'slide-through' },
    },
    'autohide-dodge': {
      default_value: true,
      widget_type: 'switch',
      key_maps: {},
      test: { pointer: 'slide-through' },
    },
    'pressure-sense': {
      default_value: true,
      widget_type: 'switch',
      key_maps: {},
      test: { pointer: 'slide-down' },
    },
    // milliseconds, 0..2000 (schema range); an AdwSpinRow in ui/general.ui
    'reveal-delay-ms': {
      default_value: 300,
      widget_type: 'int',
      test: { values: [0, 300, 1000] },
    },
    'autohide-speed': {
      default_value: 0.5,
      widget_type: 'scale',
      test: { pointer: 'slide-through', values: [0, 0.5, 1] },
    },
    'background-color': {
      default_value: [0, 0, 0, 0.5],
      widget_type: 'color',
      themed: true,
    },
    'customize-topbar': {
      default_value: false,
      widget_type: 'switch',
      key_maps: {},
      themed: true,
    },
    'topbar-border-thickness': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2, 3] },
      themed: true,
    },
    'topbar-border-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
      themed: true,
    },
    'topbar-background-color': {
      default_value: [0, 0, 0, 0.5],
      widget_type: 'color',
      themed: true,
    },
    'topbar-foreground-color': {
      default_value: [0, 0, 0, 0],
      widget_type: 'color',
      themed: true,
    },
    'topbar-blur-background': {
      default_value: false,
      widget_type: 'switch',
    },
    'customize-label': {
      default_value: false,
      widget_type: 'switch',
      key_maps: {},
      themed: true,
    },
    'hide-labels': {
      default_value: false,
      widget_type: 'switch',
      key_maps: {},
      themed: true,
    },
    'label-border-radius': {
      default_value: 0,
      widget_type: 'scale',
      themed: true,
    },
    'label-border-thickness': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2, 3] },
      themed: true,
    },
    'label-border-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
      themed: true,
    },
    'label-background-color': {
      default_value: [0, 0, 0, 0.5],
      widget_type: 'color',
      themed: true,
    },
    'label-foreground-color': {
      default_value: [0, 0, 0, 0],
      widget_type: 'color',
      themed: true,
    },
    'favorites-only': {
      default_value: false,
      widget_type: 'switch',
    },
    'click-minimizes': {
      default_value: true,
      widget_type: 'switch',
    },
    'shift-click-action': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1] },
    },
    // a count, 0..50 (schema range); an AdwSpinRow in ui/others.ui
    'recent-apps-count': {
      default_value: 20,
      widget_type: 'int',
      test: { values: [0, 20, 50] },
    },
    'menu-open-at-login': {
      default_value: false,
      widget_type: 'switch',
    },
    'keyboard-focus': {
      default_value: false,
      widget_type: 'switch',
    },
    'hotkeys-overlay': {
      default_value: false,
      widget_type: 'switch',
    },
    'drag-off-remove': {
      default_value: false,
      widget_type: 'switch',
    },
    'background-menu': {
      default_value: false,
      widget_type: 'switch',
    },
    'spring-loading': {
      default_value: false,
      widget_type: 'switch',
    },
    'toggle-autohide-shortcut': {
      default_value: [],
      widget_type: 'strv',
    },
    'click-action-spread': {
      default_value: false,
      widget_type: 'switch',
    },
    'show-all-windows-item': {
      default_value: false,
      widget_type: 'switch',
    },
    'isolate-workspaces': {
      default_value: false,
      widget_type: 'switch',
    },
    'minimized-window-tiles': {
      default_value: false,
      widget_type: 'switch',
    },
    'apps-icon': {
      default_value: true,
      widget_type: 'switch',
    },
    'apps-icon-front': {
      default_value: false,
      widget_type: 'switch',
    },
    'app-grid-pile': {
      default_value: true,
      widget_type: 'switch',
    },
    // counts, schema ranges 0..6 and 0..12; AdwSpinRows in ui/others.ui
    'app-grid-pile-recent': {
      default_value: 3,
      widget_type: 'int',
      test: { values: [0, 3, 6] },
    },
    'app-grid-pile-frequent': {
      default_value: 6,
      widget_type: 'int',
      test: { values: [0, 6, 12] },
    },
    'launcher-screen': {
      default_value: true,
      widget_type: 'switch',
    },
    'launcher-screen-on-super': {
      default_value: true,
      widget_type: 'switch',
    },
    // counts, columns and icon size: AdwSpinRows in ui/others.ui
    'launcher-screen-recent': {
      default_value: 12,
      widget_type: 'int',
      test: { values: [0, 12, 24] },
    },
    'launcher-screen-frequent': {
      default_value: 12,
      widget_type: 'int',
      test: { values: [0, 12, 24] },
    },
    'launcher-screen-columns': {
      default_value: 3,
      widget_type: 'int',
      test: { values: [0, 3, 4] },
    },
    'launcher-screen-icon-size': {
      default_value: 64,
      widget_type: 'int',
      test: { values: [32, 64, 96] },
    },
    // group keys in display order, edited as comma-separated text
    'launcher-screen-groups': {
      default_value: [],
      widget_type: 'strv',
    },
    'trash-icon': {
      default_value: false,
      widget_type: 'switch',
    },
    'trash-style': {
      default_value: 0,
      widget_type: 'dropdown',
    },
    'downloads-icon': {
      default_value: false,
      widget_type: 'switch',
    },
    'downloads-path': {
      default_value: '',
      widget_type: 'string',
    },
    'folder-stacks': {
      default_value: [],
      widget_type: 'json_array',
    },
    'downloads-stack-view': {
      default_value: 0,
      widget_type: 'dropdown',
      options: ['fan', 'grid', 'list', 'automatic'],
      test: { values: [0, 1, 2, 3] },
    },
    'downloads-stack-sort': {
      default_value: 0,
      widget_type: 'dropdown',
      options: ['date-modified', 'name', 'date-added', 'date-created', 'kind'],
      test: { values: [0, 1, 2, 3, 4] },
    },
    'downloads-stack-display': {
      default_value: 1,
      widget_type: 'dropdown',
      options: ['folder', 'stack'],
      test: { values: [0, 1] },
    },
    'downloads-stack-group': {
      default_value: 1,
      widget_type: 'dropdown',
      options: ['none', 'date', 'kind'],
      test: { values: [0, 1, 2] },
    },
    'screenshots-icon': {
      default_value: true,
      widget_type: 'switch',
    },
    'recents-stack-view': {
      default_value: 3,
      widget_type: 'dropdown',
      options: ['fan', 'grid', 'list', 'automatic'],
      test: { values: [0, 1, 2, 3] },
    },
    'recents-stack-display': {
      default_value: 1,
      widget_type: 'dropdown',
      options: ['plain', 'stack'],
      test: { values: [0, 1] },
    },
    'downloads-icon-rotate-labels': {
      default_value: false,
      widget_type: 'switch',
    },
    'documents-icon': {
      default_value: false,
      widget_type: 'switch',
    },
    'documents-path': {
      default_value: '',
      widget_type: 'string',
    },
    'max-recent-items': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [5, 8, 10, 12, 15, 20, 25] },
    },
    'mounted-icon': {
      default_value: false,
      widget_type: 'switch',
    },
    'file-drops': {
      default_value: false,
      widget_type: 'switch',
    },
    'clock-icon': {
      default_value: false,
      widget_type: 'switch',
    },
    'clock-style': {
      default_value: 0,
      widget_type: 'dropdown',
    },
    'calendar-icon': {
      default_value: false,
      widget_type: 'switch',
    },
    'peek-hidden-icons': {
      default_value: false,
      widget_type: 'switch',
    },
    'animation-fps': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { pointer: 'slide-through', values: [0, 1, 2] },
    },
    'animation-bounce-height': {
      default_value: 0,
      widget_type: 'scale',
      test: { pointer: 'slide-through', values: [0, 0.5, 1] },
    },
    'animation-bounce-frequency': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2, 3] },
    },
    'items-pullout-angle': {
      default_value: 0,
      widget_type: 'scale',
      test: { pointer: 'slide-through', values: [0, 0.5, 1] },
    },
    'animation-magnify': {
      default_value: 0,
      widget_type: 'scale',
      test: { pointer: 'slide-through', values: [0, 0.5, 1] },
    },
    'animation-spread': {
      default_value: 0,
      widget_type: 'scale',
      test: { pointer: 'slide-through', values: [0, 0.5, 1] },
    },
    'animation-rise': {
      default_value: 0,
      widget_type: 'scale',
      test: { pointer: 'slide-through', values: [0, 0.5, 1] },
    },
    'animation-rise-curve': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2] },
      themed: true,
    },
    'icon-shadow': {
      default_value: true,
      widget_type: 'switch',
    },
    'edge-distance': {
      default_value: 0,
      widget_type: 'scale',
      test: { values: [-1, 0, 1] },
    },
    'border-radius': {
      default_value: 0,
      widget_type: 'scale',
      themed: true,
    },
    'border-thickness': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2, 3] },
      themed: true,
    },
    'border-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
      themed: true,
    },
    'separator-thickness': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2, 3] },
      themed: true,
    },
    'separator-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
      themed: true,
    },
    'adaptive-contrast': {
      default_value: false,
      widget_type: 'switch',
    },
    'icon-border-radius': {
      default_value: 0,
      widget_type: 'scale',
      themed: true,
    },
    'icon-border-thickness': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2, 3] },
      themed: true,
    },
    'icon-border-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
      themed: true,
    },
    'icon-background-color': {
      default_value: [1, 1, 1, 0],
      widget_type: 'color',
      themed: true,
    },
    'dock-padding': {
      default_value: 0.5,
      widget_type: 'scale',
    },
    'icon-spacing': {
      default_value: 0.5,
      widget_type: 'scale',
    },
    'panel-mode': {
      default_value: false,
      widget_type: 'switch',
    },
    'running-indicator-size': {
      default_value: 0,
      widget_type: 'dropdown',
    },
    'running-indicator-style': {
      default_value: 0,
      widget_type: 'dropdown',
      options: [
        'default',
        'dots',
        'dot',
        'dashes',
        'dash',
        'squares',
        'square',
        'segmented',
        'solid',
        'triangles',
        'triangle',
        'diamonds',
        'diamond',
        'binary',
      ],
      test: { values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] },
    },
    'running-indicator-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
    },
    'notification-badge-size': {
      default_value: 0,
      widget_type: 'dropdown',
    },
    'notification-badge-style': {
      default_value: 0,
      widget_type: 'dropdown',
      options: [
        'default',
        'dot',
        'dash',
        'square',
        'triangle',
        'diamond',
        'count',
      ],
      test: { values: [0, 1, 2, 3, 4, 5, 6] },
    },
    'launcher-api': {
      default_value: false,
      widget_type: 'switch',
    },
    'notification-badge-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
    },
    'preferred-monitor': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2] },
    },
    'multi-monitor-preference': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2] },
    },
    'dock-location': {
      default_value: 0,
      widget_type: 'dropdown',
      // options: ['default', 'dot', 'dash', 'square', 'triangle', 'diamond'],
      test: { values: [0, 1, 2, 3] },
    },
    'icon-resolution': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2, 3] },
    },
    'blur-resolution': {
      default_value: 0,
      widget_type: 'dropdown',
    },
    'disable-blur-at-overview': {
      default_value: true,
      widget_type: 'switch',
      themed: true,
    },
    'icon-effect': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2] },
      themed: true,
    },
    'icon-effect-color': {
      default_value: [1, 1, 1, 1],
      widget_type: 'color',
      themed: true,
    },
    'msg-to-ext': {
      default_value: '',
      widget_type: 'string',
    },
    'animation-type': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { values: [0, 1, 2] },
    },
    'pressure-sense-sensitivity': {
      default_value: 0.4,
      widget_type: 'scale',
    },
    'scroll-sensitivity': {
      default_value: 0.4,
      widget_type: 'scale',
    },
    'drawing-accent-color': {
      default_value: [1.0, 0, 0, 1.0],
      widget_type: 'color',
    },
    'drawing-secondary-color': {
      default_value: [1.0, 0.6, 0, 1.0],
      widget_type: 'color',
    },
    'drawing-dark-color': {
      default_value: [0.2, 0.2, 0.2, 1.0],
      widget_type: 'color',
    },
    'drawing-light-color': {
      default_value: [1.0, 1.0, 1.0, 1.0],
      widget_type: 'color',
    },
    'drawing-dark-foreground': {
      default_value: [0.8, 0.8, 0.8, 1.0],
      widget_type: 'color',
    },
    'drawing-light-foreground': {
      default_value: [0.3, 0.3, 0.3, 1.0],
      widget_type: 'color',
    },
    'blur-background': {
      default_value: false,
      widget_type: 'switch',
      themed: true,
    },
    'glass-material': {
      default_value: false,
      widget_type: 'switch',
    },
    'glass-backdrop': {
      default_value: 1,
      widget_type: 'dropdown',
      test: { values: [0, 1] },
    },
    'glass-blur': {
      default_value: 10,
      widget_type: 'scale',
    },
    'glass-refraction': {
      default_value: 24,
      widget_type: 'scale',
    },
    'glass-rim': {
      default_value: 1,
      widget_type: 'scale',
    },
    'multi-monitor-filter': {
      default_value: 0,
      widget_type: 'dropdown',
      test: { pointer: 'slide-through', values: [0, 1, 2] },
    },
    'overview-transparent-background': {
      default_value: false,
      widget_type: 'switch',
      themed: true,
    },
    'overview-transparent-topbar-background': {
      default_value: false,
      widget_type: 'switch',
      themed: true,
    },
  });

  return settingsKeys;
};
