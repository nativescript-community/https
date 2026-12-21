import { File, knownFolders, path } from '@nativescript/core';

export enum HttpResponseEncoding {
    ASCII = 'ASCII',
    UTF8 = 'UTF-8',
    GBK = 'GBK'
}

export function getFilenameFromUrl(url: string) {
    const slashPos = url.lastIndexOf('/') + 1;
    const questionMarkPos = url.lastIndexOf('?');

    let actualFileName: string;
    if (questionMarkPos !== -1) {
        actualFileName = url.substring(slashPos, questionMarkPos);
    } else {
        actualFileName = url.substring(slashPos);
    }

    const result = path.join(knownFolders.documents().path, actualFileName);

    return result;
}

export function parseJSON(source: string): any {
    const src = source.trim();
    if (src.lastIndexOf(')') === src.length - 1) {
        return JSON.parse(src.substring(src.indexOf('(') + 1, src.lastIndexOf(')')));
    }

    return JSON.parse(src);
}

export const interceptors = [];

export function addInterceptor(interceptor) {
    interceptors.push(interceptor);
}

export const networkInterceptors = [];

export function addNetworkInterceptor(interceptor) {
    networkInterceptors.push(interceptor);
}

/**
 * Internal request header carrying `forceCacheMaxAge` to the native layer.
 * Android: read and stripped by `CacheInterceptor.FORCE_MAX_AGE_INTERCEPTOR`. iOS: read and stripped by `AlamofireWrapper`.
 */
export const FORCE_CACHE_MAX_AGE_HEADER = 'X-Https-Force-Cache-Max-Age';

/**
 * Returns the whole number of seconds to force, or undefined when the option is not usable
 * (not set, not a finite number >= 0, not a GET, or `noCache` which asks for nothing to be stored).
 */
export function getForceCacheMaxAge(opts: { cachePolicy?: string; forceCacheMaxAge?: number; method?: string }): number | undefined {
    const seconds = opts.forceCacheMaxAge;
    if (typeof seconds !== 'number' || !isFinite(seconds) || seconds < 0 || opts.cachePolicy === 'noCache' || (opts.method && opts.method.toUpperCase() !== 'GET')) {
        return undefined;
    }
    return Math.floor(seconds);
}

function getHeader(headers: { [k: string]: string } | undefined, name: string): string | undefined {
    if (headers) {
        const lowerName = name.toLowerCase();
        for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === lowerName) {
                return headers[key];
            }
        }
    }
    return undefined;
}

/**
 * What a later ranged request checks the partial file against: the strong ETag, else `Last-Modified`.
 * Without any of them a server cannot tell that the file changed, so a download cannot be resumed.
 */
export function getResumeValidator(headers: { [k: string]: string } | undefined): string | undefined {
    const etag = getHeader(headers, 'ETag');
    if (etag && !etag.startsWith('W/')) {
        return etag;
    }
    return getHeader(headers, 'Last-Modified') || undefined;
}

/**
 * `If-Range` makes the server answer 200 with the whole file instead of 206 when the validator no longer matches.
 */
export function getResumeHeaders(offset: number, validator: string): { [k: string]: string } {
    return { Range: `bytes=${offset}-`, 'If-Range': validator };
}

/**
 * What the response of a request made with `getResumeHeaders` means for a partial file of `offset` bytes.
 * `append` is false when the server sent the whole file again; `totalLength` is the size of the whole file when known.
 * @throws when the server answered 206 for another range than the one asked: the partial file is useless then.
 */
export function getResumeResponse(statusCode: number, headers: { [k: string]: string } | undefined, offset: number): { append: boolean; totalLength?: number } {
    if (statusCode !== 206) {
        return { append: false };
    }
    const match = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(getHeader(headers, 'Content-Range') || '');
    if (!match || parseInt(match[1], 10) !== offset) {
        throw new Error(`unexpected Content-Range "${getHeader(headers, 'Content-Range')}" for a resume at ${offset}`);
    }
    return { append: true, totalLength: match[2] === '*' ? undefined : parseInt(match[2], 10) };
}

// holds the validator the partial file of a `resumeFile` was downloaded against
export const RESUME_STATE_EXTENSION = '.resume';

export function removeIfExists(filePath: string) {
    if (File.exists(filePath)) {
        File.fromPath(filePath).removeSync();
    }
}

export function clearResumeState(resumeFile: string) {
    removeIfExists(resumeFile);
    removeIfExists(resumeFile + RESUME_STATE_EXTENSION);
}

/**
 * Headers to add to the request of a `resumeFile` and the size of the partial file the response goes after (0 when it starts over).
 * `Accept-Encoding: identity` as a compressed body would not have the size the offsets are counted in.
 */
export function getResumeRequest(resumeFile: string): { offset: number; headers: { [k: string]: string } } {
    const headers = { 'Accept-Encoding': 'identity' };
    const stateFile = resumeFile + RESUME_STATE_EXTENSION;
    if (File.exists(resumeFile) && File.exists(stateFile)) {
        const offset = File.fromPath(resumeFile).size;
        const validator = File.fromPath(stateFile).readTextSync();
        if (offset > 0 && validator) {
            return { offset, headers: { ...headers, ...getResumeHeaders(offset, validator) } };
        }
    }
    return { offset: 0, headers };
}

/**
 * Prepares the files of a `resumeFile` for the body of the response of a request made with `getResumeRequest`.
 * @returns undefined when the body is not the file (an error status), else what to do with it: see `getResumeResponse`
 * `contentLength` is the length of the whole file when known.
 */
export function startResumeDownload(resumeFile: string, offset: number, statusCode: number, headers: { [k: string]: string } | undefined, bodyLength: number) {
    if (statusCode === 416) {
        // the partial file does not fit the file of the server: next request starts again
        clearResumeState(resumeFile);
        return undefined;
    }
    if (statusCode < 200 || statusCode >= 300) {
        return undefined;
    }
    try {
        const { append, totalLength } = getResumeResponse(statusCode, headers, offset);
        if (!append) {
            // the old bytes must not stay next to the validator of the new file
            removeIfExists(resumeFile);
        }
        const validator = getResumeValidator(headers);
        if (validator) {
            File.fromPath(resumeFile + RESUME_STATE_EXTENSION).writeTextSync(validator);
        } else {
            removeIfExists(resumeFile + RESUME_STATE_EXTENSION);
        }
        let contentLength = bodyLength;
        if (append) {
            contentLength = totalLength ?? (bodyLength >= 0 ? offset + bodyLength : bodyLength);
        }
        return { append, offset: append ? offset : 0, contentLength };
    } catch (error) {
        clearResumeState(resumeFile);
        throw error;
    }
}

/**
 * Makes `onProgress` count the bytes of the partial file the body goes after.
 * `getOffset` is asked on every call: iOS only knows it once the first bytes arrived.
 */
export function offsetProgress(onProgress: (current: number, total: number) => void, getOffset: () => number) {
    return (current: number, total: number) => {
        const offset = getOffset();
        onProgress(offset + current, total >= 0 ? offset + total : total);
    };
}
