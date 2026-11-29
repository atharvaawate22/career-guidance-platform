Profile: loadtest/results/profile/after-fix3-lru.cpuprofile
Sampled 105.1 s, busy (non-idle) 83.8 s

| Category | Self time (s) | % of busy |
|---|---:|---:|
| GC | 36.45 | 43.5% |
| node core | 11.16 | 13.3% |
| startup: module loading | 5.36 | 6.4% |
| app code | 4.21 | 5.0% |
| JSON.stringify | 3.56 | 4.2% |
| native: (anonymous) | 2.95 | 3.5% |
| pg (driver + row parsing) | 2.94 | 3.5% |
| V8/program | 2.67 | 3.2% |
| express | 2.44 | 2.9% |
| native: writeUtf8String | 1.72 | 2.1% |
| native: writev | 1.52 | 1.8% |
| pino logging | 1.35 | 1.6% |
| zod | 1.32 | 1.6% |
| native: utf8Slice | 1.16 | 1.4% |
| other deps | 1.14 | 1.4% |
| ioredis | 1.03 | 1.2% |
| native: update | 0.66 | 0.8% |
| native: writeString | 0.53 | 0.6% |
| native: Hash | 0.29 | 0.3% |
| JSON.parse | 0.28 | 0.3% |
| native: runMicrotasks | 0.22 | 0.3% |
| helmet | 0.21 | 0.3% |
| sentry | 0.10 | 0.1% |
| native: close | 0.10 | 0.1% |
| native: initialize | 0.10 | 0.1% |
| native: digest | 0.10 | 0.1% |
| native: HTTPParser | 0.10 | 0.1% |
| native: compileFunction | 0.09 | 0.1% |
| etag/hash | 0.01 | 0.0% |
| native: getLibuvNow | 0.00 | 0.0% |
| native: getpeername | 0.00 | 0.0% |
| native: set length | 0.00 | 0.0% |
| native: RegExp: ^(?:\/)(?:\/$)?$ | 0.00 | 0.0% |
| native: ref | 0.00 | 0.0% |
| native: base64Slice | 0.00 | 0.0% |
| native: createUnsafeArrayBuffer | 0.00 | 0.0% |
| native: set natives | 0.00 | 0.0% |
| native: run | 0.00 | 0.0% |
| native: remove | 0.00 | 0.0% |
| native: free | 0.00 | 0.0% |
| native: RegExp: \s+ | 0.00 | 0.0% |
| native: WriteWrap | 0.00 | 0.0% |
| native: setNoDelay | 0.00 | 0.0% |
| native: RegExp: ^[\^_`a-zA-Z\-0-9!#$%&'*+.|~]+$ | 0.00 | 0.0% |
| native: base64Write | 0.00 | 0.0% |
| native: FSReqCallback | 0.00 | 0.0% |
| native: reallyExit | 0.00 | 0.0% |

| Top functions by self time | Self time (s) | % of busy |
|---|---:|---:|
| `(garbage collector)  [(native)]` | 36.45 | 43.5% |
| `stringify  [express:1029]` | 3.15 | 3.8% |
| `(anonymous)  [(native)]` | 2.95 | 3.5% |
| `(program)  [(native)]` | 2.67 | 3.2% |
| `wrapSafe  [node:internal/modules/cjs/loader:1422]` | 2.61 | 3.1% |
| `writeUtf8String  [(native)]` | 1.72 | 2.1% |
| `writev  [(native)]` | 1.52 | 1.8% |
| `cacheSet  [app:config/redis.js:55]` | 1.39 | 1.7% |
| `utf8Slice  [(native)]` | 1.16 | 1.4% |
| `parseDataRowMessage  [pg-protocol:227]` | 1.13 | 1.3% |
| `slice  [node:buffer:635]` | 1.11 | 1.3% |
| `handleWriteReq  [node:internal/stream_base_commons:46]` | 0.71 | 0.8% |
| `update  [(native)]` | 0.66 | 0.8% |
| `loggingMiddleware  [pino-http:138]` | 0.61 | 0.7% |
| `write  [node:buffer:634]` | 0.58 | 0.7% |
| `writeString  [(native)]` | 0.53 | 0.6% |
| `setHeader  [node:_http_outgoing:653]` | 0.50 | 0.6% |
| `inst._zod.parse  [zod:2347]` | 0.49 | 0.6% |
| `realpathSync  [node:fs:2664]` | 0.48 | 0.6% |
| `emit  [node:events:471]` | 0.43 | 0.5% |
| `stringify  [pino:375]` | 0.41 | 0.5% |
| `handle  [router:149]` | 0.41 | 0.5% |
| `(anonymous)  [express-rate-limit:703]` | 0.39 | 0.5% |
| `read  [node:internal/modules/package_json_reader:48]` | 0.38 | 0.5% |
