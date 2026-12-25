package main

import "embed"

//go:embed scripts/inbox.sh
var embeddedInboxScript []byte

//go:embed dsh-plugin/index.js dsh-plugin/package.json dsh-plugin/cordis.patch.yml dsh-plugin/icon.svg dsh-plugin/README.md dsh-plugin/locale/*.json
var embeddedDSHPlugin embed.FS
