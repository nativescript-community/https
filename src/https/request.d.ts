import { File, HttpRequestOptions, ImageSource } from '@nativescript/core';
import * as Https from './request.common';

export function getManager(): any; // okhttp3.OkHttpClient or AFHTTPSessionManager

export interface HttpsSSLPinningOptions {
    host: string;
    certificate: string;
    allowInvalidCertificates?: boolean;
    validatesDomainName?: boolean;
    commonName?: string;
}
export interface CacheOptions {
    diskLocation: string;
    diskSize: number;
    memorySize?: number;
    /**
     * Android only.
     * @deprecated acts on any GET carrying a `Cache-Control` request header, for the whole client. Use the per request `forceCacheMaxAge` option instead.
     */
    forceCache?: boolean;
}

export interface HttpsFormDataParam {
    data: any;
    parameterName: string;
    fileName?: string;
    contentType?: string;
}

export interface HttpsRequestObject {
    [key: string]: string | number | boolean | HttpsRequestObject | any[] | HttpsFormDataParam;
}

export interface Headers {
    [k: string]: string;
}

export type CachePolicy = 'noCache' | 'onlyCache' | 'ignoreCache' | 'offlineCache';
export interface HttpsRequestOptions extends HttpRequestOptions {
    url: string;
    tag?: string; // optional request tag to allow to cancel it
    method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH' | 'HEAD' | 'OPTIONS';
    headers?: Headers;
    params?: HttpsRequestObject;
    body?: HttpsRequestObject | HttpsFormDataParam[] | File;
    /**
     * content can be used to pass native custom okhttp3.RequestBody
     */
    content?: string | any;
    /**
     * Default 10 (seconds).
     */
    timeout?: number;

    /**
     * On Android large responses may crash the app (fi. https://httpbin.org/bytes/10000).
     * By setting this to true and when not using useLegacy, we allow large responses on the main thread (which this plugin currently does).
     * Note that once set to true, this policy remains active until the app is killed.
     */
    allowLargeResponse?: boolean;

    /**
     * iOS for now
     */
    onProgress?: (current: number, total: number) => void;

    /**
     * default to true. Put to false to run response callback on current thread
     */
    responseOnMainThread?: boolean;
    progressOnMainThread?: boolean;

    cachePolicy?: CachePolicy;

    nativeCachePolicy?: any;

    /**
     * Enforce caching of this request's response for N seconds, even if the server does not support it
     * (no `Cache-Control` / `Expires`) or forbids it (`no-store`, `no-cache`...).
     * The server's own cache headers are replaced by `Cache-Control: max-age=N`; requests without this option keep the server's cache semantics untouched.
     * Needs a cache (see `setCache`) and only applies to GET requests and 200 responses.
     * While the stored response is younger than N seconds it is served without any network call
     * (`ignoreCache` skips the stored response, `noCache` disables the option).
     * iOS: not applied with `earlyResolve`.
     */
    forceCacheMaxAge?: number;

    /**
     * Path of a partial file to download into and resume from, for big GET downloads on a flaky connection.
     * The body is written to this file, and `toFile(destination)` moves it to `destination` once complete.
     * When the request or the body fails, what was received is kept: calling `request` again with the same `resumeFile` goes on where it stopped
     * (`contentLength` and `onProgress` then count the bytes already downloaded). If the server cannot tell the file did not change
     * (no `ETag` / `Last-Modified`) or sends it from the start again, the download simply starts over.
     * Delete `resumeFile` and `resumeFile + '.resume'` to abandon a download. Needs the legacy response.
     */
    resumeFile?: string;

    /**
     * default to true. Android and iOS only store cookies in memory! it will be cleared after an app restart
     */
    cookiesEnabled?: boolean;

    /**
     * iOS only: Resolve request promise as soon as headers are received, before download completes.
     * This allows inspecting status/headers and cancelling before full download.
     * When true, toFile()/toJSON()/etc. will wait for download completion.
     * Default: false (waits for full download before resolving)
     */
    earlyResolve?: boolean;

    /**
     * iOS only: Response size threshold (in bytes) for using file download vs memory loading.
     * Responses larger than this will be downloaded to temp file (memory efficient).
     * Responses smaller will be loaded into memory (faster for small responses).
     * Default: 1048576 (1 MB). Set to 0 to always use memory, -1 to always use file download.
     */
    downloadSizeThreshold?: number;
}

export interface HttpsResponse<T = any> {
    headers?: Headers;
    statusCode?: number;
    contentLength: number;
    content?: T;
    response?: string;
    reason?: string;
    description?: string;
    url?: string;
    failure?: any;
}

export interface HttpsRequest {
    nativeRequest;
    cancel();
    run(success, failure);
}

export interface HttpsResponseLegacy<T = any> {
    contentLength: number;
    toArrayBuffer(): ArrayBuffer;
    toArrayBufferAsync(): Promise<ArrayBuffer>;

    toString(): string;
    toStringAsync(): Promise<string>;
    toJSON(): T;
    toJSONAsync(): Promise<T>;
    toImage(): Promise<ImageSource>;
    // toImageAsync(): Promise<ImageSource>;
    toFile(destinationFilePath: string): Promise<File>;
    // toFileAsync(destinationFilePath: string): Promise<File>;
}

export function enableSSLPinning(options: HttpsSSLPinningOptions);

export function disableSSLPinning();

// export declare function request<T = any>(options: HttpsRequestOptions): Promise<HttpsResponse<HttpsResponseLegacy<T>>>;
export declare function request<T = any, U extends boolean = true>(
    options: HttpsRequestOptions,
    useLegacy?: U
): U extends true ? Promise<HttpsResponse<HttpsResponseLegacy<T>>> : Promise<HttpsResponse<T>>;
export function setCache(options?: CacheOptions);
export function clearCache();
export function removeCachedResponse(url: string);
export function createRequest(opts: HttpsRequestOptions): HttpsRequest;
export function cancelRequest(tag: string);
export function cancelAllRequests();
export function clearCookies();
export function addNetworkInterceptor(interceptor);

export function getClient(opts: Partial<HttpsRequestOptions>);
export * from './request.common';
