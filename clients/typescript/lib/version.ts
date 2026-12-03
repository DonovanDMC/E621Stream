// sent in identify as <registry>:<package>, so advisories can be aimed at versions with a problem
// not read from package.json: it's outside rootDir so tsc won't build it, and json imports need import attributes, which older browsers loading this without a bundler don't have. a test keeps them in step
export const LIBRARY = "npm:e621stream";
export const VERSION = "0.2.0";
