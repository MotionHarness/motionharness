# MotionHarness Project Format

Environment-independent ZIP validation and the mh-react-project current-work format. createCompositionPackage and inspectCompositionPackage handle source/data files under work/ and content-addressed originals/. Paths, exact file indexes, sizes, CRC and SHA-256 are checked before use.

Version-2 VMGs may also carry optional `editor.audioLayout` metadata for either
project type: `{version:2,clips:[{key,row,source?}]}`, Studio's remembered
display row per sound. Readers check version, shape, unique keys and bounds
(`readAudioLayout`); Studio matches rows to clips itself. Older Standard packages
may instead carry `editor.standardAudioLayout` (`{version:1,audioFingerprint,rows}`),
read only to migrate rows saved for exactly that audio. Unsupported/invalid
metadata is discarded, and packages without it remain valid. This adds no
authored source files or audio track membership and does not include the `.mh`
directory.

Packages do not contain history, recovery state, compiled artifacts or node_modules. Source need not compile. workState identifies previewable or unverified material; the CLI currently conservatively emits unverified. Host code owns file collection, extraction and frozen dependency preparation. Old MHC/source manifest APIs are removed.
