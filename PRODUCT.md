# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Local-music listeners who maintain their own audio libraries (e.g., FLAC/MP3 with local LRC lyrics) across macOS, Windows, and Android, and want an immersive desktop/mobile playback experience with audio-reactive visuals rather than a cloud streaming client.

## Product Purpose

NanoMusic is a cross-platform local music player built on Tauri 2, React, TypeScript, and Three.js. It combines local library scanning, automatic same-directory LRC lyric matching, embedded album art extraction, playlists and play queues, listening statistics, bounded UI/lyric/audio plugins (API 2.0), and audio-reactive visual themes (spatial lyrics, wave mesh, waveform, particles, ring spectrum, matrix earth, rainy window, and external visual scenes).

## Positioning

A local-first, cross-platform music player that pairs native desktop/mobile audio playback and extensible bounded plugins with real-time Web Audio / Three.js visual scenes and lyrics, without requiring cloud accounts or streaming subscriptions.

## Operating Context

- Desktop primary surfaces on macOS and Windows (Tauri 2 webview shell), plus an Android port under active device verification.
- macOS uses a dedicated compact home view, grouped sidebar, fixed search toolbar, native window controls/menus, and keyboard shortcuts (`Cmd+O`, `Cmd+Shift+O`, `Cmd+,`, `Cmd+F`, `Cmd+Shift+P`, `T` for effect picker), while preserving the full immersive playback view.
- Supports both light browsing/library management (Home, Favorites, Daily 10, Recently Played, Custom Playlists, Search, Stats, Settings, Plugin Management, Theme Settings) and full-screen audio-reactive playback.

## Capabilities and Constraints

- Tech stack: React, TypeScript, Vite, Tauri 2 (Rust backend), Canvas, Web Audio API, Three.js. Frontend entry: `src/App.tsx`, styles in `src/styles.css`, `src/browse.css`, `src/macos.css`, `src/extensionSettings.css`.
- Must preserve existing playback controls, macOS-specific layout/window chrome adaptations (`MacHomeContent.tsx`, `MacBrowseViews.tsx`, `MacSettingsWindow.tsx`, `MacTrackTable.tsx`, `macos.css`), immersive visual scene rendering, keyboard shortcuts, and bounded plugin/theme extension contracts (API 2.0).
- Must respect system reduced-motion preferences (static lyrics when reduced motion is enabled) and window-hidden/occluded pause of visual refreshes.
- Album covers must come from embedded metadata or explicit matching; never fabricate covers for tracks that have none (keep initial-letter placeholder).
- Inferred from repository docs (`README.md`, `package.json`, `src/`): visual polish and layout refinement should remove generic AI-generated look while keeping the player functional, responsive, and compatible with existing tests and builds (`bun run build`, `npm run test:mac`).

## Product Principles

- Keep music playback and local library navigation effortless and uncluttered; visual effects serve listening immersion rather than obscuring controls.
- Respect platform ergonomics (compact native-feeling macOS workspace, clean Windows desktop layout, unobtrusive immersive playback).
- Maintain strict separation between core player reliability and optional visual scenes/plugins.
- Avoid generic, templated UI patterns; layout hierarchy, typography, and spacing should feel crafted for a dedicated audio instrument.
