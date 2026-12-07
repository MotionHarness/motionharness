export const BRIDGE_MIN_CLI = '0.1.0';

const release = version => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
  if (!match) throw new Error(`Invalid CLI version: ${version}`);
  return match.slice(1, 4).map(Number);
};

export function cliRange(cliVersion, minimum = BRIDGE_MIN_CLI) {
  const [major, minor] = release(cliVersion), [minMajor, minMinor, minPatch] = release(minimum);
  if (minMajor > major || minMajor === major && (minMinor > minor || minMinor === minor && minPatch > release(cliVersion)[2])) {
    throw new Error(`BRIDGE_MIN_CLI ${minimum} is newer than the CLI ${cliVersion} it ships with`);
  }
  return { minInclusive: minimum, maxExclusive: `${major}.${minor + 1}.0-0` };
}
