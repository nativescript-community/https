import { knownFolders, path } from '@nativescript/core';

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
