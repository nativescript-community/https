import { File, ImageSource, Utils } from '@nativescript/core';
import { CacheOptions, HttpsFormDataParam, HttpsRequest, HttpsRequestOptions, HttpsResponse, HttpsSSLPinningOptions, HttpsResponseLegacy as IHttpsResponseLegacy } from '.';
import {
    HttpResponseEncoding,
    RESUME_STATE_EXTENSION,
    clearResumeState,
    getFilenameFromUrl,
    getForceCacheMaxAge,
    getResumeRequest,
    offsetProgress,
    parseJSON,
    removeIfExists,
    startResumeDownload
} from './request.common';
export { HttpResponseEncoding, addInterceptor, addNetworkInterceptor } from './request.common';

let cache: NSURLCache;

export function setCache(options?: CacheOptions) {
    if (options) {
        cache = NSURLCache.alloc().initWithMemoryCapacityDiskCapacityDiskPath(options.memorySize, options.diskSize, options.diskLocation);
    } else {
        cache = null;
    }
    NSURLCache.sharedURLCache = cache;
}

export function clearCache() {
    NSURLCache.sharedURLCache.removeAllCachedResponses();
}

export function removeCachedResponse(url: string) {
    NSURLCache.sharedURLCache.removeCachedResponseForRequest(createNSRequest(url));
}

interface Ipolicies {
    def: AFSecurityPolicy;
    secured: boolean;
    secure?: AFSecurityPolicy;
}

const policies: Ipolicies = {
    def: AFSecurityPolicy.defaultPolicy(),
    secured: false
};

policies.def.allowInvalidCertificates = true;
policies.def.validatesDomainName = false;

const configuration = NSURLSessionConfiguration.defaultSessionConfiguration;
let manager = AFHTTPSessionManager.alloc().initWithSessionConfiguration(configuration);

export function getManager(): AFHTTPSessionManager {
    return manager;
}

type WillCacheBlock = (session: NSURLSession, task: NSURLSessionDataTask, cacheResponse: NSCachedURLResponse) => NSCachedURLResponse;
interface WillCacheState {
    // taskIdentifier -> seconds, tasks made with `forceCacheMaxAge`
    forced: Map<number, number>;
    // tasks made with `cachePolicy: 'noCache'`
    noCache: Set<number>;
    // block set by the app with `getManager().setDataTaskWillCacheResponseBlock`
    userBlock?: WillCacheBlock;
}
const willCacheStates = new WeakMap<AFHTTPSessionManager, WillCacheState>();

// headers a stored response must not keep: the body is stored already decoded, and a validator would
// make the expired entry revalidate, a 304 then dropping the forced lifetime
const FORCED_DROPPED_HEADERS = ['cache-control', 'expires', 'pragma', 'vary', 'age', 'date', 'etag', 'last-modified', 'content-encoding', 'content-length'];

function forceCachedResponse(cacheResponse: NSCachedURLResponse, maxAge: number) {
    const response = cacheResponse.response;
    if (!(response instanceof NSHTTPURLResponse) || response.statusCode !== 200) {
        return cacheResponse;
    }
    const headers = NSMutableDictionary.dictionary<string, string>();
    response.allHeaderFields.enumerateKeysAndObjectsUsingBlock((key: string, value: string) => {
        if (!FORCED_DROPPED_HEADERS.includes(key.toLowerCase())) {
            headers.setValueForKey(value, key);
        }
    });
    headers.setValueForKey(`max-age=${maxAge}`, 'Cache-Control');
    // the age of a stored response is counted from its Date
    headers.setValueForKey(new Date().toUTCString(), 'Date');
    const forced = NSHTTPURLResponse.alloc().initWithURLStatusCodeHTTPVersionHeaderFields(response.URL, 200, 'HTTP/1.1', headers);
    return NSCachedURLResponse.alloc().initWithResponseDataUserInfoStoragePolicy(forced, cacheResponse.data, cacheResponse.userInfo, NSURLCacheStoragePolicy.Allowed);
}

/**
 * The manager has a single will-cache block: ours is installed once and serves `noCache` and `forceCacheMaxAge` tasks.
 * The app's own block, set later through the manager, is kept and called for every other task.
 */
function getWillCacheState(sessionManager: AFHTTPSessionManager) {
    let state = willCacheStates.get(sessionManager);
    if (!state) {
        const currentState: WillCacheState = { forced: new Map(), noCache: new Set() };
        state = currentState;
        willCacheStates.set(sessionManager, currentState);
        const setNativeBlock = sessionManager.setDataTaskWillCacheResponseBlock;
        setNativeBlock.call(sessionManager, (session, task, cacheResponse) => {
            const identifier = task.taskIdentifier;
            if (currentState.noCache.has(identifier)) {
                return null;
            }
            const maxAge = currentState.forced.get(identifier);
            if (maxAge !== undefined) {
                return forceCachedResponse(cacheResponse, maxAge);
            }
            return currentState.userBlock ? currentState.userBlock(session, task, cacheResponse) : cacheResponse;
        });
        sessionManager.setDataTaskWillCacheResponseBlock = (block) => {
            currentState.userBlock = block;
        };
    }
    return state;
}
// NSURLSession looks up its delegate's methods when it is created: a block set after the first task is never called
getWillCacheState(manager);

type DataBlock = (session: NSURLSession, task: NSURLSessionDataTask, data: NSData) => void;
interface ResumeWriter {
    file: string;
    // size of the partial file the request asked to go on from
    offset: number;
    // set by the first bytes of the body: what the response means for the file
    started?: { append: boolean; offset: number; contentLength: number };
    // the body is not the file (error status)
    ignored?: boolean;
    handle?: NSFileHandle;
    error?: Error;
}
interface ResumeState {
    // taskIdentifier -> tasks made with `resumeFile`
    writers: Map<number, ResumeWriter>;
    // block set by the app with `getManager().setDataTaskDidReceiveDataBlock`
    userBlock?: DataBlock;
}
const resumeStates = new WeakMap<AFHTTPSessionManager, ResumeState>();

function getResponseHeaders(response: NSHTTPURLResponse) {
    const headers: { [k: string]: string } = {};
    response.allHeaderFields?.enumerateKeysAndObjectsUsingBlock((key: string, value: string) => (headers[key] = value));
    return headers;
}

function writeResumeData(writer: ResumeWriter, task: NSURLSessionDataTask, data: NSData) {
    if (writer.error || writer.ignored) {
        return;
    }
    try {
        if (!writer.handle) {
            const response = task.response as NSHTTPURLResponse;
            writer.started = startResumeDownload(writer.file, writer.offset, response.statusCode, getResponseHeaders(response), response.expectedContentLength);
            if (!writer.started) {
                writer.ignored = true;
                return;
            }
            if (!File.exists(writer.file)) {
                NSFileManager.defaultManager.createFileAtPathContentsAttributes(writer.file, null, null);
            }
            writer.handle = NSFileHandle.fileHandleForWritingToURLError(NSURL.fileURLWithPath(writer.file));
            writer.handle.seekToEndOfFile();
        }
        writer.handle.writeDataError(data);
    } catch (error) {
        // the failure of the task reports it
        writer.error = error;
        task.cancel();
    }
}

function closeResumeWriter(sessionManager: AFHTTPSessionManager, task: NSURLSessionTask) {
    const writers = resumeStates.get(sessionManager)?.writers;
    const writer = writers?.get(task.taskIdentifier);
    if (writer) {
        writers.delete(task.taskIdentifier);
        if (writer.handle) {
            writer.handle.closeAndReturnError();
            writer.handle = null;
        }
    }
    return writer;
}

/**
 * The manager has a single did-receive-data block: ours is installed once and writes the body of the `resumeFile` tasks to their file.
 * The app's own block, set later through the manager, is kept and called for every task.
 */
function getResumeState(sessionManager: AFHTTPSessionManager) {
    let state = resumeStates.get(sessionManager);
    if (!state) {
        const currentState: ResumeState = { writers: new Map() };
        state = currentState;
        resumeStates.set(sessionManager, currentState);
        const setNativeBlock = sessionManager.setDataTaskDidReceiveDataBlock;
        setNativeBlock.call(sessionManager, (session, task, data) => {
            const writer = currentState.writers.get(task.taskIdentifier);
            if (writer) {
                writeResumeData(writer, task, data);
            }
            currentState.userBlock?.(session, task, data);
        });
        sessionManager.setDataTaskDidReceiveDataBlock = (block) => {
            currentState.userBlock = block;
        };
    }
    return state;
}
getResumeState(manager);

export function enableSSLPinning(options: HttpsSSLPinningOptions) {
    const url = NSURL.URLWithString(options.host);
    manager = AFHTTPSessionManager.alloc().initWithSessionConfiguration(configuration).initWithBaseURL(url);
    getWillCacheState(manager);
    getResumeState(manager);
    if (!policies.secure) {
        policies.secure = AFSecurityPolicy.policyWithPinningMode(AFSSLPinningMode.PublicKey);
        policies.secure.allowInvalidCertificates = Utils.isDefined(options.allowInvalidCertificates) ? options.allowInvalidCertificates : false;
        policies.secure.validatesDomainName = Utils.isDefined(options.validatesDomainName) ? options.validatesDomainName : true;
        const data = NSData.dataWithContentsOfFile(options.certificate);
        policies.secure.pinnedCertificates = NSSet.setWithObject(data);
    }
    policies.secured = true;
}

export function disableSSLPinning() {
    policies.secured = false;
}

function nativeToObj(data, encoding?) {
    let content: any;
    if (data instanceof NSDictionary) {
        content = {};
        data.enumerateKeysAndObjectsUsingBlock((key, value, stop) => {
            content[key] = nativeToObj(value, encoding);
        });
        return content;
    } else if (data instanceof NSArray) {
        content = [];
        data.enumerateObjectsUsingBlock((value, index, stop) => {
            content[index] = nativeToObj(value, encoding);
        });
        return content;
    } else if (data instanceof NSData) {
        let code = NSUTF8StringEncoding; // long:4

        if (encoding === HttpResponseEncoding.GBK) {
            code = CFStringEncodings.kCFStringEncodingGB_18030_2000; // long:1586
        } else if (encoding === HttpResponseEncoding.ASCII) {
            code = NSASCIIStringEncoding;
        }

        let encodedString = NSString.alloc().initWithDataEncoding(data, code);

        // If UTF8 string encoding fails try with ISO-8859-1
        if (!encodedString) {
            code = NSISOLatin1StringEncoding; // long:5
            encodedString = NSString.alloc().initWithDataEncoding(data, code);
        }

        return encodedString.toString();
    } else {
        return data;
    }
}

function getData(data, encoding?) {
    let content: any;
    if (data && data.class) {
        const nEncoding = encoding === 'ascii' ? NSASCIIStringEncoding : NSUTF8StringEncoding;
        if (data.enumerateKeysAndObjectsUsingBlock || data instanceof NSArray) {
            const serial = NSJSONSerialization.dataWithJSONObjectOptionsError(data, NSJSONWritingOptions.PrettyPrinted);
            content = NSString.alloc().initWithDataEncoding(serial, nEncoding)?.toString();
        } else if (data instanceof NSData) {
            content = NSString.alloc().initWithDataEncoding(data, nEncoding)?.toString();
        } else {
            content = data;
        }

        try {
            content = JSON.parse(content);
        } catch (ignore) {}
    } else if (typeof data === 'object') {
        content = JSON.stringify(data);
    } else {
        content = data;
    }
    return content;
}

function createNSRequest(url: string): NSMutableURLRequest {
    return NSMutableURLRequest.alloc().initWithURL(NSURL.URLWithString(url));
}

class HttpsResponseLegacy implements IHttpsResponseLegacy {
    //     private callback?: com.nativescript.https.OkhttpResponse.OkHttpResponseAsyncCallback;
    constructor(
        private data: NSDictionary<string, any> & NSData & NSArray<any>,
        public contentLength,
        private url: string,
        // the body went to this file
        private resumeFile?: string
    ) {}
    toArrayBufferAsync(): Promise<ArrayBuffer> {
        throw new Error('Method not implemented.');
    }

    arrayBuffer: ArrayBuffer;
    toArrayBuffer() {
        if (!this.data) {
            return null;
        }
        if (this.arrayBuffer) {
            return this.arrayBuffer;
        }
        if (this.data instanceof NSData) {
            this.arrayBuffer = interop.bufferFromData(this.data);
        } else {
            this.arrayBuffer = interop.bufferFromData(NSKeyedArchiver.archivedDataWithRootObject(this.data));
        }
        return this.arrayBuffer;
    }
    stringResponse: string;
    toString(encoding?: HttpResponseEncoding) {
        if (!this.data) {
            return null;
        }
        if (this.stringResponse) {
            return this.stringResponse;
        }
        if (this.jsonResponse) {
            this.stringResponse = JSON.stringify(this.jsonResponse);
            return this.stringResponse;
        }
        if (typeof this.data === 'string') {
            this.stringResponse = this.data;
            return this.data;
        } else {
            const data = nativeToObj(this.data, encoding);
            if (typeof data === 'string') {
                this.stringResponse = data;
            } else {
                this.jsonResponse = data;
                this.stringResponse = JSON.stringify(data);
            }
            return this.stringResponse;
        }
    }
    toStringAsync(encoding?: HttpResponseEncoding) {
        return Promise.resolve(this.toString(encoding));
    }
    jsonResponse: any;
    toJSON<T>(encoding?: HttpResponseEncoding) {
        if (!this.data) {
            return null;
        }
        if (this.jsonResponse) {
            return this.jsonResponse;
        }
        if (this.stringResponse) {
            this.jsonResponse = parseJSON(this.stringResponse);
            return this.jsonResponse;
        }
        const data = nativeToObj(this.data, encoding);
        if (typeof data === 'object') {
            this.jsonResponse = data;
            return data;
        }
        this.stringResponse = data;
        this.jsonResponse = data ? parseJSON(data) : null;
        return this.jsonResponse as T;
    }
    toJSONAsync<T>(encoding?: HttpResponseEncoding) {
        return Promise.resolve<T>(this.toJSON(encoding));
    }
    imageSource: ImageSource;
    async toImage(): Promise<ImageSource> {
        if (!this.data) {
            return Promise.resolve(null);
        }
        if (this.imageSource) {
            return Promise.resolve(this.imageSource);
        }
        const r = await new Promise<ImageSource>((resolve, reject) => {
            (UIImage as any).tns_decodeImageWithDataCompletion(this.data, (image) => {
                if (image) {
                    resolve(new ImageSource(image));
                } else {
                    reject(new Error('Response content may not be converted to an Image'));
                }
            });
        });
        this.imageSource = r;
        return r;
    }
    file: File;
    async toFile(destinationFilePath?: string): Promise<File> {
        if (this.file) {
            return Promise.resolve(this.file);
        }
        if (this.resumeFile) {
            return this.resumeToFile(destinationFilePath || getFilenameFromUrl(this.url));
        }
        if (!this.data) {
            return Promise.resolve(null);
        }
        const r = await new Promise<File>((resolve, reject) => {
            if (!destinationFilePath) {
                destinationFilePath = getFilenameFromUrl(this.url);
            }
            if (this.data instanceof NSData) {
                // ensure destination path exists by creating any missing parent directories
                const file = File.fromPath(destinationFilePath);

                const result = this.data.writeToFileAtomically(destinationFilePath, true);
                if (result) {
                    resolve(file);
                } else {
                    reject(new Error(`Cannot save file with path: ${destinationFilePath}.`));
                }
            } else {
                reject(new Error(`Cannot save file with path: ${destinationFilePath}.`));
            }
        });
        this.file = r;
        return r;
    }
    private resumeToFile(destinationFilePath: string) {
        if (this.resumeFile !== destinationFilePath) {
            removeIfExists(destinationFilePath);
            NSFileManager.defaultManager.moveItemAtURLToURLError(NSURL.fileURLWithPath(this.resumeFile), NSURL.fileURLWithPath(destinationFilePath));
            if (!File.exists(destinationFilePath)) {
                throw new Error(`cannot move ${this.resumeFile} to ${destinationFilePath}`);
            }
        }
        removeIfExists(this.resumeFile + RESUME_STATE_EXTENSION);
        this.file = File.fromPath(destinationFilePath);
        return this.file;
    }
}

function AFFailure(resolve, reject, task: NSURLSessionDataTask, error: NSError, useLegacy: boolean, url) {
    if (error.code === -999) {
        return reject(error);
    }
    let getHeaders = () => ({});
    const sendi = {
        task,
        contentLength: task?.countOfBytesReceived,
        reason: error.localizedDescription,
        get headers() {
            return getHeaders();
        }
    } as any as HttpsResponse;
    const response = error.userInfo.valueForKey(AFNetworkingOperationFailingURLResponseErrorKey) as NSHTTPURLResponse;
    if (!Utils.isNullOrUndefined(response)) {
        sendi.statusCode = response.statusCode;
        getHeaders = function () {
            const dict = response.allHeaderFields;
            if (dict) {
                const headers = {};
                dict.enumerateKeysAndObjectsUsingBlock((k, v) => (headers[k] = v));
                return headers;
            }
            return null;
        };
    }

    const data: NSDictionary<string, any> & NSData & NSArray<any> = error.userInfo.valueForKey(AFNetworkingOperationFailingURLResponseDataErrorKey);
    const parsedData = getData(data);
    const failingURL = error.userInfo.objectForKey('NSErrorFailingURLKey');
    if (useLegacy) {
        if (!sendi.statusCode) {
            return reject(error);
        }
        const failure: any = {
            error,
            description: error.description,
            reason: error.localizedDescription,
            url: failingURL ? failingURL.description : url
        };
        if (policies.secured === true) {
            failure.description = '@nativescript-community/https > Invalid SSL certificate! ' + error.description;
        }
        sendi.failure = failure;
        sendi.content = new HttpsResponseLegacy(data, sendi.contentLength, url);
        resolve(sendi);
    } else {
        const response: any = {
            error,
            body: parsedData,
            contentLength: sendi.contentLength,
            description: error.description,
            reason: error.localizedDescription,
            url: failingURL ? failingURL.description : url
        };

        if (policies.secured === true) {
            response.description = '@nativescript-community/https > Invalid SSL certificate! ' + response.description;
        }
        sendi.content = parsedData;
        sendi.response = response;

        resolve(sendi);
    }
}

function bodyToNative(cont) {
    let dict;
    if (Array.isArray(cont)) {
        dict = NSArray.arrayWithArray(cont.map((item) => bodyToNative(item)));
    } else if (Utils.isObject(cont)) {
        dict = NSMutableDictionary.new<string, any>();
        Object.keys(cont).forEach((key) => dict.setValueForKey(bodyToNative(cont[key]), key));
    } else {
        dict = cont;
    }
    return dict;
}

const runningRequests: { [k: string]: NSURLSessionDataTask } = {};

export function cancelRequest(tag: string) {
    if (runningRequests[tag]) {
        runningRequests[tag].cancel();
    }
}

export function cancelAllRequests() {
    Object.values(runningRequests).forEach((request) => {
        request.cancel();
    });
}

export function clearCookies() {
    const storage = NSHTTPCookieStorage.sharedHTTPCookieStorage;
    const cookies = storage.cookies;
    cookies.enumerateObjectsUsingBlock((cookie) => {
        storage.deleteCookie(cookie);
    });
}
export function getCookie(key: string) {
    const storage = NSHTTPCookieStorage.sharedHTTPCookieStorage;
    const cookies = storage.cookies;
    if (cookies) {
        let result;
        // TODO: stop when found
        cookies.enumerateObjectsUsingBlock((cookie: NSHTTPCookie, index, stop: interop.Pointer | interop.Reference<boolean>) => {
            storage.deleteCookie(cookie);
            if (cookie.name === key) {
                result = cookie.value;
            }
        });
        return result;
    }
}
// A body the JSON path below can not carry: a file, raw bytes or text that is not JSON (XML, form-urlencoded...). Any method but GET/HEAD uploads it as is, like PUT.
function hasRawBody(opts: HttpsRequestOptions) {
    if (opts.method === 'GET' || opts.method === 'HEAD') {
        return false;
    }
    if (opts.body instanceof File || opts.content instanceof NSData) {
        return true;
    }
    if (typeof opts.body === 'string') {
        try {
            JSON.parse(opts.body);
        } catch (error) {
            return true;
        }
    }
    return false;
}

export function createRequest(opts: HttpsRequestOptions, useLegacy: boolean = true): HttpsRequest {
    const type = opts.headers && opts.headers['Content-Type'] ? opts.headers['Content-Type'] : 'application/json';
    let resumeWriter: ResumeWriter;
    let resumeHeaders: { [k: string]: string };
    if (opts.resumeFile) {
        if (!useLegacy || (opts.method && opts.method !== 'GET') || type.startsWith('multipart/form-data')) {
            throw new Error('resumeFile needs a GET request with the legacy response');
        }
        const resumeRequest = getResumeRequest(opts.resumeFile);
        resumeWriter = { file: opts.resumeFile, offset: resumeRequest.offset };
        resumeHeaders = resumeRequest.headers;
    }
    // the file is not JSON, whatever the request asks for
    if (type.startsWith('application/json') && !resumeWriter) {
        manager.requestSerializer = AFJSONRequestSerializer.serializer();
        manager.responseSerializer = AFJSONResponseSerializer.serializerWithReadingOptions(NSJSONReadingOptions.AllowFragments);
    } else {
        manager.requestSerializer = AFHTTPRequestSerializer.serializer();
        manager.responseSerializer = AFHTTPResponseSerializer.serializer();
    }
    manager.requestSerializer.allowsCellularAccess = true;
    manager.requestSerializer.HTTPShouldHandleCookies = opts.cookiesEnabled !== false;
    manager.securityPolicy = policies.secured === true ? policies.secure : policies.def;

    if (opts.cachePolicy) {
        switch (opts.cachePolicy) {
            case 'noCache':
                // nothing is stored: the will-cache block of the task returns null
                break;
            case 'offlineCache':
            case 'onlyCache':
                manager.requestSerializer.cachePolicy = NSURLRequestCachePolicy.ReturnCacheDataDontLoad;
                break;
            case 'ignoreCache':
                manager.requestSerializer.cachePolicy = NSURLRequestCachePolicy.ReloadIgnoringLocalCacheData;
                break;
        }
    } else if (opts.nativeCachePolicy) {
        manager.requestSerializer.cachePolicy = opts.nativeCachePolicy;
    } else {
        manager.requestSerializer.cachePolicy = NSURLRequestCachePolicy.UseProtocolCachePolicy;
    }
    const heads = opts.headers;
    let headers: NSMutableDictionary<string, any> = null;
    if (heads) {
        headers = NSMutableDictionary.dictionary();
        Object.keys(heads).forEach(
            (key) => {
                if (heads[key]) {
                    headers.setValueForKey(heads[key], key);
                }
            }
            // manager.requestSerializer.setValueForHTTPHeaderField(
            //     heads[key] as any,
            //     key
            // )
        );
    }

    manager.requestSerializer.timeoutInterval = opts.timeout ? opts.timeout : 10;

    const forceCacheMaxAge = cache ? getForceCacheMaxAge(opts) : undefined;
    const willCacheState = opts.cachePolicy === 'noCache' || forceCacheMaxAge !== undefined ? getWillCacheState(manager) : undefined;
    function trackTask(newTask: NSURLSessionTask) {
        if (!willCacheState) {
            return;
        }
        if (opts.cachePolicy === 'noCache') {
            willCacheState.noCache.add(newTask.taskIdentifier);
        } else {
            willCacheState.forced.set(newTask.taskIdentifier, forceCacheMaxAge);
        }
    }
    function untrackTask(oldTask: NSURLSessionTask) {
        if (willCacheState && oldTask) {
            willCacheState.noCache.delete(oldTask.taskIdentifier);
            willCacheState.forced.delete(oldTask.taskIdentifier);
        }
    }

    const onProgress = opts.onProgress && resumeWriter ? offsetProgress(opts.onProgress, () => resumeWriter.started?.offset ?? resumeWriter.offset) : opts.onProgress;
    const progress = onProgress
        ? (progress: NSProgress) => {
              if (opts.progressOnMainThread === false || (opts.progressOnMainThread === undefined && opts.responseOnMainThread === false)) {
                  onProgress(progress.completedUnitCount, progress.totalUnitCount);
              } else {
                  Utils.dispatchToMainThread(() => {
                      onProgress(progress.completedUnitCount, progress.totalUnitCount);
                  });
              }
          }
        : null;
    let task: NSURLSessionDataTask;
    const tag = opts.tag;

    function clearRunningRequest() {
        if (tag) {
            delete runningRequests[tag];
        }
    }
    return {
        get nativeRequest() {
            return task;
        },
        cancel: () => task && task.cancel(),
        run(resolve, reject) {
            const success = function (task: NSURLSessionDataTask, data?: any) {
                clearRunningRequest();
                untrackTask(task);
                if (resumeWriter) {
                    closeResumeWriter(manager, task);
                }
                // TODO: refactor this code with failure one.
                // the body of a `resumeFile` is in the file, not in `data`
                const resumed = resumeWriter?.started;
                const contentLength = resumed ? resumed.contentLength : task.countOfBytesReceived;
                const content = useLegacy ? new HttpsResponseLegacy(resumed ? null : data, contentLength, opts.url, resumed ? resumeWriter.file : undefined) : getData(data);
                let getHeaders = () => ({});
                const sendi = {
                    content,
                    contentLength,
                    get headers() {
                        return getHeaders();
                    }
                } as any as HttpsResponse;

                const response = task.response as NSHTTPURLResponse;
                if (!Utils.isNullOrUndefined(response)) {
                    sendi.statusCode = response.statusCode;
                    getHeaders = function () {
                        const dict = response.allHeaderFields;
                        if (dict) {
                            const headers = {};
                            dict.enumerateKeysAndObjectsUsingBlock((k, v) => (headers[k] = v));
                            return headers;
                        }
                        return null;
                    };
                }
                resolve(sendi);

                // if (AFResponse.reason) {
                //     sendi.reason = AFResponse.reason;
                // }
            };
            const failure = function (task: NSURLSessionDataTask, error: any) {
                clearRunningRequest();
                untrackTask(task);
                if (resumeWriter) {
                    // what was received stays in the file for the next request
                    closeResumeWriter(manager, task);
                    if (resumeWriter.error) {
                        return reject(resumeWriter.error);
                    }
                    if ((task.response as NSHTTPURLResponse)?.statusCode === 416) {
                        clearResumeState(resumeWriter.file);
                    }
                }
                AFFailure(resolve, reject, task, error, useLegacy, opts.url);
            };
            if (type.startsWith('multipart/form-data')) {
                switch (opts.method) {
                    case 'POST':
                        // we need to remove the Content-Type or the boundary wont be set correctly
                        headers.removeObjectForKey('Content-Type');
                        task = manager.POSTParametersHeadersConstructingBodyWithBlockProgressSuccessFailure(
                            opts.url,
                            null,
                            headers,
                            (formData) => {
                                (opts.body as HttpsFormDataParam[]).forEach((param) => {
                                    if (param.fileName && param.contentType) {
                                        if (param.data instanceof NSURL) {
                                            formData.appendPartWithFileURLNameFileNameMimeTypeError(param.data, param.parameterName, param.fileName, param.contentType);
                                        } else if (param.data instanceof File) {
                                            formData.appendPartWithFileURLNameFileNameMimeTypeError(NSURL.fileURLWithPath(param.data.path), param.parameterName, param.fileName, param.contentType);
                                        } else {
                                            let data = param.data;
                                            if (typeof data === 'string') {
                                                data = NSString.stringWithString(data).dataUsingEncoding(NSUTF8StringEncoding);
                                            } else if (data instanceof ArrayBuffer) {
                                                const buffer = new Uint8Array(data);
                                                data = NSData.dataWithData(buffer as any);
                                            } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
                                                // Stolen from core xhr, not sure if we should use InternalAccessor, but it provides fast access.
                                                // @ts-ignore
                                                const buffer = new Uint8Array(Blob.InternalAccessor.getBuffer(data).buffer.slice(0) as ArrayBuffer);
                                                data = NSData.dataWithData(buffer as any);
                                            }

                                            formData.appendPartWithFileDataNameFileNameMimeType(data, param.parameterName, param.fileName, param.contentType);
                                        }
                                    } else {
                                        formData.appendPartWithFormDataName(NSString.stringWithString(param.data).dataUsingEncoding(NSUTF8StringEncoding), param.parameterName);
                                    }
                                });
                            },
                            progress,
                            success,
                            failure
                        );
                        break;
                    default:
                        throw new Error('method_not_supported_multipart');
                }
            } else if (opts.method === 'PUT' || hasRawBody(opts)) {
                if (opts.body instanceof File) {
                    const request = createNSRequest(opts.url);
                    request.HTTPMethod = opts.method;
                    Object.keys(heads).forEach((k) => {
                        request.setValueForHTTPHeaderField(heads[k], k);
                    });
                    task = manager.uploadTaskWithRequestFromFileProgressCompletionHandler(
                        request,
                        NSURL.fileURLWithPath(opts.body.path),
                        progress,
                        (response: NSURLResponse, responseObject: any, error: NSError) => {
                            if (error) {
                                failure(task, error);
                            } else {
                                success(task, responseObject);
                            }
                        }
                    );
                    task.resume();
                } else {
                    let data: NSData;
                    // TODO: add support for Buffers
                    if (opts.content instanceof NSData) {
                        data = opts.content;
                    } else if (typeof opts.body === 'string') {
                        data = NSString.stringWithString(opts.body).dataUsingEncoding(NSUTF8StringEncoding);
                    } else {
                        data = NSString.stringWithString(JSON.stringify(opts.body)).dataUsingEncoding(NSUTF8StringEncoding);
                    }
                    const request = createNSRequest(opts.url);
                    request.HTTPMethod = opts.method;
                    Object.keys(heads).forEach((k) => {
                        request.setValueForHTTPHeaderField(heads[k], k);
                    });
                    task = manager.uploadTaskWithRequestFromDataProgressCompletionHandler(request, data, progress, (response: NSURLResponse, responseObject: any, error: NSError) => {
                        if (error) {
                            failure(task, error);
                        } else {
                            success(task, responseObject);
                        }
                    });
                    task.resume();
                }
            } else {
                let dict = null;
                if (opts.body) {
                    if (typeof opts.body === 'string') {
                        dict = NSJSONSerialization.JSONObjectWithDataOptionsError(NSString.stringWithString(opts.body).dataUsingEncoding(NSUTF8StringEncoding), 0 as any);
                    } else {
                        dict = NSJSONSerialization.JSONObjectWithDataOptionsError(NSString.stringWithString(JSON.stringify(opts.body)).dataUsingEncoding(NSUTF8StringEncoding), 0 as any);
                    }
                } else if (typeof opts.content === 'string') {
                    dict = NSJSONSerialization.JSONObjectWithDataOptionsError(NSString.stringWithString(opts.content).dataUsingEncoding(NSUTF8StringEncoding), 0 as any);
                }
                let requestHeaders = headers;
                if (resumeHeaders) {
                    requestHeaders = headers || NSMutableDictionary.dictionary();
                    Object.keys(resumeHeaders).forEach((key) => requestHeaders.setValueForKey(resumeHeaders[key], key));
                }
                task = manager.dataTaskWithHTTPMethodURLStringParametersHeadersUploadProgressDownloadProgressSuccessFailure(
                    opts.method,
                    opts.url,
                    dict,
                    requestHeaders,
                    progress,
                    progress,
                    success,
                    failure
                );
                if (resumeWriter) {
                    getResumeState(manager).writers.set(task.taskIdentifier, resumeWriter);
                }
                trackTask(task);
                task.resume();
            }
            if (task && tag) {
                runningRequests[tag] = task;
            }
        }
    };
}
export function request(opts: HttpsRequestOptions, useLegacy: boolean = true) {
    return new Promise((resolve, reject) => {
        try {
            createRequest(opts, useLegacy).run(resolve, reject);
        } catch (error) {
            reject(error);
        }
    });
}

// Android only
export function getClient(opts: Partial<HttpsRequestOptions>) {
    return undefined;
}
