Profile: loadtest/results/profile/before-caching.cpuprofile
Sampled 106.3 s, busy (non-idle) 83.3 s

| Category | Self time (s) | % of busy |
|---|---:|---:|
| GC | 32.91 | 39.5% |
| node core | 10.49 | 12.6% |
| startup: module loading | 7.92 | 9.5% |
| app code | 6.59 | 7.9% |
| JSON.stringify | 3.25 | 3.9% |
| pg (driver + row parsing) | 3.10 | 3.7% |
| V8/program | 2.52 | 3.0% |
| native: (anonymous) | 2.34 | 2.8% |
| express | 2.07 | 2.5% |
| other deps | 1.86 | 2.2% |
| native: writeUtf8String | 1.77 | 2.1% |
| ioredis | 1.50 | 1.8% |
| pino logging | 1.36 | 1.6% |
| native: writev | 1.03 | 1.2% |
| native: update | 0.93 | 1.1% |
| native: utf8Slice | 0.87 | 1.0% |
| zod | 0.72 | 0.9% |
| native: runMicrotasks | 0.60 | 0.7% |
| native: writeString | 0.30 | 0.4% |
| native: close | 0.21 | 0.2% |
| JSON.parse | 0.19 | 0.2% |
| native: writeBuffer | 0.19 | 0.2% |
| sentry | 0.10 | 0.1% |
| native: getpeername | 0.10 | 0.1% |
| native: set natives | 0.10 | 0.1% |
| native: utf8Write | 0.09 | 0.1% |
| native: free | 0.09 | 0.1% |
| native: set length | 0.08 | 0.1% |
| helmet | 0.01 | 0.0% |
| etag/hash | 0.00 | 0.0% |
| native: RegExp: ^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$ | 0.00 | 0.0% |
| native: digest | 0.00 | 0.0% |
| native: init | 0.00 | 0.0% |
| native: Hash | 0.00 | 0.0% |
| native: WriteWrap | 0.00 | 0.0% |
| native: open | 0.00 | 0.0% |
| native: setNoDelay | 0.00 | 0.0% |
| native: getLibuvNow | 0.00 | 0.0% |
| native: FSReqCallback | 0.00 | 0.0% |
| native: connect | 0.00 | 0.0% |
| native: get name | 0.00 | 0.0% |
| native: getHashes | 0.00 | 0.0% |
| native: RegExp: \s+ | 0.00 | 0.0% |
| native: createUnsafeArrayBuffer | 0.00 | 0.0% |
| native: RegExp: ^(?:\/api\/v1\/whatsapp\/webhook)(?:\/$)?(?=\/|$) | 0.00 | 0.0% |
| native: HmacJob | 0.00 | 0.0% |
| native: compileFunction | 0.00 | 0.0% |
| native: instantiate | 0.00 | 0.0% |
| native: RegExp: ^\s*([^;\s]*)(?:;|\s|$) | 0.00 | 0.0% |
| native: destroySSL | 0.00 | 0.0% |
| native: shutdown | 0.00 | 0.0% |
| native: unconsume | 0.00 | 0.0% |

| Top functions by self time | Self time (s) | % of busy |
|---|---:|---:|
| `(garbage collector)  [(native)]` | 32.91 | 39.5% |
| `cacheGet  [app:config/redis.js:43]` | 3.30 | 4.0% |
| `stringify  [express:1029]` | 2.87 | 3.4% |
| `wrapSafe  [node:internal/modules/cjs/loader:1422]` | 2.85 | 3.4% |
| `(program)  [(native)]` | 2.52 | 3.0% |
| `(anonymous)  [(native)]` | 2.34 | 2.8% |
| `writeUtf8String  [(native)]` | 1.77 | 2.1% |
| `slice  [node:buffer:635]` | 1.66 | 2.0% |
| `writev  [(native)]` | 1.03 | 1.2% |
| `update  [(native)]` | 0.93 | 1.1% |
| `utf8Slice  [(native)]` | 0.87 | 1.0% |
| `(anonymous)  [app:modules/cutoffs/cutoffs.repository.js:96]` | 0.73 | 0.9% |
| `cacheSet  [app:config/redis.js:55]` | 0.72 | 0.9% |
| `read  [node:internal/modules/package_json_reader:48]` | 0.66 | 0.8% |
| `parseRow  [pg:63]` | 0.64 | 0.8% |
| `handleWriteReq  [node:internal/stream_base_commons:46]` | 0.61 | 0.7% |
| `runMicrotasks  [(native)]` | 0.60 | 0.7% |
| `realpathSync  [node:fs:2664]` | 0.57 | 0.7% |
| `Module._findPath  [node:internal/modules/cjs/loader:663]` | 0.47 | 0.6% |
| `parseDataRowMessage  [pg-protocol:227]` | 0.45 | 0.5% |
| `emit  [node:events:471]` | 0.41 | 0.5% |
| `dlopen  [(native)]` | 0.40 | 0.5% |
| `addRootCerts  [(native)]` | 0.40 | 0.5% |
| `readFileUtf8  [(native)]` | 0.40 | 0.5% |
