// The release gate uses the same real React project journey as milestone M6.
if (!process.argv[2] || !process.argv[3]) throw new Error('Usage: node products/cli/release/verify.mjs <mh-binary> <new-proof-directory>');
await import('../tests/verify-composition-installed.mjs');
