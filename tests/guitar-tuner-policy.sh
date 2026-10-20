#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
nix shell nixpkgs#nodejs_22 --command node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read = path => readFileSync(path, 'utf8');
const module = read('hosts/cyberspace/caddy/services/guitar-tuner.nix');
assert.match(module, /config\.services\.cyberspace\.tlsConfig/);
assert.match(module, /root \* \$\{pkgs\.guitar-tuner\}/);
assert.match(module, /registeredServices\.guitar-tuner/);
assert.match(module, /https:\/\/tuner\.\$\{domain\}/);
assert.match(module, /microphone=\(self\), camera=\(\)/);
assert.match(module, /nosniff/);
assert.doesNotMatch(module, /reverse_proxy|allowedTCPPorts|funnel|http:\/\/:/i);
assert.match(read('hosts/cyberspace/caddy/services/default.nix'), /\.\/guitar-tuner\.nix/);
assert.match(read('pkgs/default.nix'), /guitar-tuner = pkgs\.callPackage \.\/guitar-tuner/);
const pkg = read('pkgs/guitar-tuner/default.nix');
assert.match(pkg, /buildNpmPackage/);
assert.match(pkg, /npmDepsHash = "sha256-/);
assert.doesNotMatch(pkg, /fakeHash|AAAAAAAAAAAAAAAA/);
console.log('PASS: tuner HTTPS/static/network/package policy');
JS
