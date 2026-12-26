// The package's server build bypasses the static/Cloudflare driver.
import { nextSampleEnv, publicSampleValue } from './public-sample.mjs';

const value = publicSampleValue(process.cwd(), 'server', process.env.POLKU_PUBLIC_SAMPLE);
Object.assign(process.env, nextSampleEnv(value));
