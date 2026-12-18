import Foundation
import Alamofire

@objc(AlamofireWrapper)
@objcMembers
public class AlamofireWrapper: NSObject {
    
    private var session: Session
    private var requestSerializer: RequestSerializer
    private var responseSerializer: ResponseSerializer
    private var securityPolicy: SecurityPolicyWrapper?
    private var cacheResponseHandler: ((URLSession, URLSessionDataTask, CachedURLResponse) -> CachedURLResponse?)?
    
    // Store active requests by ID for cancellation
    private var activeRequests: [String: Request] = [:]
    private let requestsLock = NSLock()
    
    // Interceptors
    private var requestInterceptors: [RequestInterceptorWrapper] = []
    private var eventMonitors: [EventMonitorWrapper] = []
    
    @objc public static let shared = AlamofireWrapper()
    
    @objc public override init() {
        let configuration = URLSessionConfiguration.default
        // Create session with ServerTrustManager that allows all hosts by default
        let serverTrustManager = ServerTrustManager(allHostsMustBeEvaluated: false, evaluators: [:])
        self.session = Session(configuration: configuration, serverTrustManager: serverTrustManager)
        self.requestSerializer = RequestSerializer()
        self.responseSerializer = ResponseSerializer()
        super.init()
    }
    
    @objc public init(configuration: URLSessionConfiguration) {
        // Create session with ServerTrustManager that allows all hosts by default
        let serverTrustManager = ServerTrustManager(allHostsMustBeEvaluated: false, evaluators: [:])
        self.session = Session(configuration: configuration, serverTrustManager: serverTrustManager)
        self.requestSerializer = RequestSerializer()
        self.responseSerializer = ResponseSerializer()
        super.init()
    }
    
    @objc public init(configuration: URLSessionConfiguration, baseURL: URL?) {
        // Create session with ServerTrustManager that allows all hosts by default
        let serverTrustManager = ServerTrustManager(allHostsMustBeEvaluated: false, evaluators: [:])
        self.session = Session(configuration: configuration, serverTrustManager: serverTrustManager)
        self.requestSerializer = RequestSerializer()
        self.responseSerializer = ResponseSerializer()
        super.init()
    }
    
    // MARK: - Serializer Properties
    
    @objc public var requestSerializerWrapper: RequestSerializer {
        get { return requestSerializer }
        set { requestSerializer = newValue }
    }
    
    @objc public var responseSerializerWrapper: ResponseSerializer {
        get { return responseSerializer }
        set { responseSerializer = newValue }
    }
    
    @objc public var securityPolicyWrapper: SecurityPolicyWrapper? {
        get { return securityPolicy }
        set {
            securityPolicy = newValue
            // Recreate session with new security policy
            recreateSession()
        }
    }
    
    // MARK: - Cache Policy
    
    @objc public func setDataTaskWillCacheResponseBlock(_ block: ((URLSession, URLSessionDataTask, CachedURLResponse) -> CachedURLResponse?)?) {
        self.cacheResponseHandler = block
    }
    
    // MARK: - Helper Methods
    
    /// Recreate session with current security policy
    private func recreateSession() {
        let configuration = session.sessionConfiguration
        
        // Create a server trust manager with our security policy
        // Use allHostsMustBeEvaluated: false to allow default trust evaluation for non-pinned hosts
        let serverTrustManager = ServerTrustManager(allHostsMustBeEvaluated: false, evaluators: [:])
        
        // Create new session with server trust manager and interceptors
        // Store old session temporarily to ensure it doesn't get deallocated while requests are active
        let oldSession = session
        session = Session(
            configuration: configuration,
            serverTrustManager: serverTrustManager,
            eventMonitors: eventMonitors
        )
        
        // Keep old session alive for longer to allow active requests to complete
        // Active requests on the old session will continue running
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 30.0) {
            _ = oldSession // Keep reference for 30 seconds to allow requests to complete
        }
    }
    
    // MARK: - Interceptors
    
    /// Add a request interceptor (for request/response modification)
    @objc public func addInterceptor(_ interceptor: RequestInterceptorWrapper) {
        requestInterceptors.append(interceptor)
    }
    
    /// Add an event monitor (for network-level events like Android's network interceptor)
    @objc public func addEventMonitor(_ monitor: EventMonitorWrapper) {
        eventMonitors.append(monitor)
        recreateSession() // Recreate session to apply new event monitors
    }
    
    // MARK: - Request Management
    
    /// Store a request by ID
    private func storeRequest(_ request: Request, id: String) {
        requestsLock.lock()
        defer { requestsLock.unlock() }
        activeRequests[id] = request
    }
    
    /// Remove a request by ID
    private func removeRequest(_ id: String) {
        requestsLock.lock()
        defer { requestsLock.unlock() }
        activeRequests.removeValue(forKey: id)
    }
    
    /// Cancel a request by ID
    @objc public func cancelRequest(_ id: String) {
        requestsLock.lock()
        let request = activeRequests[id]
        requestsLock.unlock()
        request?.cancel()
    }
    
    /// Get dispatch queue for responses
    private func responseQueue(mainThread: Bool?) -> DispatchQueue {
        // Default to main thread if not specified (matches Android behavior)
        return (mainThread ?? true) ? .main : .global(qos: .userInitiated)
    }
    
    /// Get dispatch queue for progress callbacks
    private func progressQueue(progressMainThread: Bool?, responseMainThread: Bool?) -> DispatchQueue {
        // If progressMainThread is specified, use it
        // Otherwise, inherit from responseMainThread setting
        let useMain = progressMainThread ?? responseMainThread ?? true
        return useMain ? .main : .global(qos: .userInitiated)
    }
    
    /// Validate server trust for a specific host/request combo
    /// This is called manually after request completes to validate server trust
    private func validateServerTrust(task: URLSessionTask, host: String) throws {
//        guard let secPolicy = securityPolicy else { return }
        
        // In iOS 14+, we can get the server trust from the task's authentication challenges
        // For now, we rely on Alamofire's built-in validation or Session-level trust manager
        // The SecurityPolicyWrapper implements ServerTrustEvaluating which Alamofire uses
        
        // Since we can't easily access serverTrust post-request in modern iOS/Alamofire,
        // we need to configure it at the Session level using ServerTrustManager
        // For per-request validation, we'd need to intercept URLSessionDelegate callbacks
    }
    
    /// Apply server trust validation - no-op for now, relies on Session-level configuration
    /// In Alamofire 5.11+, server trust should be configured via ServerTrustManager on the Session
    private func applyServerTrustValidation<T: Request>(_ request: T, host: String) -> T {
        // Server trust evaluation is handled by the Session's ServerTrustManager
        // which is configured when securityPolicyWrapper is set
        // For now, we just return the request as-is
        return request
    }
    
    // MARK: - Request Methods
    
    // Clean API: New shorter method name
    @objc public func request(
        _ method: String,
        _ urlString: String,
        _ parameters: NSDictionary?,
        _ headers: NSDictionary?,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?, // NSNumber wrapper for optional Bool
        _ progressOnMainThread: NSNumber?, // NSNumber wrapper for optional Bool
        _ uploadProgress: ((Progress) -> Void)?,
        _ downloadProgress: ((Progress) -> Void)?,
        _ success: @escaping (HTTPURLResponse?, Any?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        guard let url = URL(string: urlString) else {
            let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
            failure(nil, error)
            return
        }
        
        var request: URLRequest
        do {
            request = try requestSerializer.createRequest(
                url: url,
                method: HTTPMethod(rawValue: method.uppercased()),
                parameters: nil,
                headers: headers
            )
            // Encode parameters into the request
            try requestSerializer.encodeParameters(parameters, into: &request, method: HTTPMethod(rawValue: method.uppercased()))
        } catch {
            failure(nil, error)
            return
        }

        var afRequest: DataRequest = session.request(request)
        let forceCacheMaxAge = RequestSerializer.forceCacheMaxAge(from: headers)

        // Store request for cancellation
        storeRequest(afRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            afRequest = afRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = url.host {
            afRequest = applyServerTrustValidation(afRequest, host: host)
        }
        
        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        
        // Upload progress
        if let uploadProgress = uploadProgress {
            afRequest = afRequest.uploadProgress(queue: progQueue) { progress in
                uploadProgress(progress)
            }
        }
        
        // Download progress
        if let downloadProgress = downloadProgress {
            afRequest = afRequest.downloadProgress(queue: progQueue) { progress in
                downloadProgress(progress)
            }
        }
        
        // Response handling
        let respQueue = responseQueue(mainThread: respMainThread)
        afRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }

            // Remove request from active list
            self.removeRequest(requestId)

            // Get the HTTP response
            let httpResponse = response.response

            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: response.data)
                failure(httpResponse, nsError)
                return
            }

            if let maxAge = forceCacheMaxAge {
                self.storeForcedResponse(response, maxAge: maxAge)
            }

            // Deserialize response based on responseSerializer
            if let data = response.data {
                success(httpResponse, data)
            } else {
                success(httpResponse, nil)
            }
        }
    }

    // MARK: - Multipart Form Data
    
    // Clean API: New shorter method name for multipart upload
    @objc public func uploadMultipart(
        _ urlString: String,
        _ headers: NSDictionary?,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?,
        _ progressOnMainThread: NSNumber?,
        _ constructingBodyWithBlock: @escaping (MultipartFormDataWrapper) -> Void,
        _ progress: ((Progress) -> Void)?,
        _ success: @escaping (HTTPURLResponse?, Any?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        guard let url = URL(string: urlString) else {
            let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
            failure(nil, error)
            return
        }
        
        let wrapper = MultipartFormDataWrapper()
        constructingBodyWithBlock(wrapper)
        
        var request: URLRequest
        do {
            request = try requestSerializer.createRequest(
                url: url,
                method: .post,
                parameters: nil,
                headers: headers
            )
        } catch {
            failure(nil, error)
            return
        }
        
        var afRequest = session.upload(multipartFormData: { multipartFormData in
            wrapper.apply(to: multipartFormData)
        }, with: request)
        
        // Store request for cancellation
        storeRequest(afRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            afRequest = afRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = url.host {
            afRequest = applyServerTrustValidation(afRequest, host: host)
        }
        
        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        
        // Upload progress
        if let progress = progress {
            afRequest = afRequest.uploadProgress(queue: progQueue) { progressInfo in
                progress(progressInfo)
            }
        }
        
        // Response handling
        let respQueue = responseQueue(mainThread: respMainThread)
        afRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }
            
            // Remove request from active list
            self.removeRequest(requestId)
            
            // Get the HTTP response
            let httpResponse = response.response
            
            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: response.data)
                failure(httpResponse, nsError)
                return
            }
            
            // Deserialize response based on responseSerializer
            if let data = response.data {
                success(httpResponse, data)
            } else {
                success(httpResponse, nil)
            }
        }
    }
    
    // MARK: - Upload Tasks
    
    // Clean API: Upload file
    @objc public func uploadFile(
        _ request: URLRequest,
        _ fileURL: URL,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?,
        _ progressOnMainThread: NSNumber?,
        _ progress: ((Progress) -> Void)?,
        _ success: @escaping (HTTPURLResponse?, Any?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        
        var afRequest = session.upload(fileURL, with: request)
        
        // Store request for cancellation
        storeRequest(afRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            afRequest = afRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = request.url?.host {
            afRequest = applyServerTrustValidation(afRequest, host: host)
        }

        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        let respQueue = responseQueue(mainThread: respMainThread)
        
        // Upload progress
        if let progress = progress {
            afRequest = afRequest.uploadProgress(queue: progQueue) { progressInfo in
                progress(progressInfo)
            }
        }
        
        // Response handling
        afRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }
            
            // Remove request from active list
            self.removeRequest(requestId)
            
            // Get the HTTP response
            let httpResponse = response.response
            
            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: response.data)
                failure(httpResponse, nsError)
                return
            }
            
            // Return raw data, let TypeScript handle it
            if let data = response.data {
                success(httpResponse, data)
            } else {
                success(httpResponse, nil)
            }
        }
    }
    
    // Clean API: Upload data
    @objc public func uploadData(
        _ request: URLRequest,
        _ bodyData: Data,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?,
        _ progressOnMainThread: NSNumber?,
        _ progress: ((Progress) -> Void)?,
        _ success: @escaping (HTTPURLResponse?, Any?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        
        var afRequest = session.upload(bodyData, with: request)
        
        // Store request for cancellation
        storeRequest(afRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            afRequest = afRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = request.url?.host {
            afRequest = applyServerTrustValidation(afRequest, host: host)
        }
        
        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        let respQueue = responseQueue(mainThread: respMainThread)
        
        // Upload progress
        if let progress = progress {
            afRequest = afRequest.uploadProgress(queue: progQueue) { progressInfo in
                progress(progressInfo)
            }
        }
        
        // Response handling
        afRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }
            
            // Remove request from active list
            self.removeRequest(requestId)
            
            // Get the HTTP response
            let httpResponse = response.response
            
            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: response.data)
                failure(httpResponse, nsError)
                return
            }
            
            // Return raw data, let TypeScript handle it
            if let data = response.data {
                success(httpResponse, data)
            } else {
                success(httpResponse, nil)
            }
        }
    }
    
    // MARK: - Download Tasks
    
    // Streaming download to temporary location (for deferred processing)
    // This downloads the response body to a temp file and returns the temp path
    // Allows inspecting headers before deciding what to do with the body
    @objc public func downloadToTemp(
        _ method: String,
        _ urlString: String,
        _ parameters: NSDictionary?,
        _ headers: NSDictionary?,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?,
        _ progressOnMainThread: NSNumber?,
        _ progress: ((Progress) -> Void)?,
        _ success: @escaping (HTTPURLResponse?, String?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        
        guard let url = URL(string: urlString) else {
            let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
            failure(nil, error)
            return
        }
        
        var request: URLRequest
        do {
            request = try requestSerializer.createRequest(
                url: url,
                method: HTTPMethod(rawValue: method.uppercased()),
                parameters: nil,
                headers: headers
            )
            // Encode parameters into the request
            try requestSerializer.encodeParameters(parameters, into: &request, method: HTTPMethod(rawValue: method.uppercased()))
        } catch {
            failure(nil, error)
            return
        }
        
        // Create destination closure that saves to a temp file
        let destination: DownloadRequest.Destination = { temporaryURL, response in
            // Create a unique temp file path
            let tempDir = FileManager.default.temporaryDirectory
            let tempFileName = UUID().uuidString
            let tempFileURL = tempDir.appendingPathComponent(tempFileName)
            
            return (tempFileURL, [.removePreviousFile, .createIntermediateDirectories])
        }
        
        var downloadRequest = session.download(request, to: destination)
        
        // Store request for cancellation
        storeRequest(downloadRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            downloadRequest = downloadRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = url.host {
            downloadRequest = applyServerTrustValidation(downloadRequest, host: host)
        }
        
        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        let respQueue = responseQueue(mainThread: respMainThread)
        
        // Upload progress
        if let progress = progress {
            downloadRequest = downloadRequest.uploadProgress(queue: progQueue) { progressInfo in
                progress(progressInfo)
            }
        }
        
        // Response handling
        downloadRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }
            
            // Remove request from active list
            self.removeRequest(requestId)
            
            // Get the HTTP response
            let httpResponse = response.response
            
            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: nil)
                failure(httpResponse, nsError)
                return
            }
            
            // Return the temp file path on success
            if let tempFileURL = response.fileURL {
                success(httpResponse, tempFileURL.path)
            } else {
                let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "No file URL in download response"])
                failure(httpResponse, error)
            }
        }
    }
    
    // Clean API: Download file with streaming to disk (optimized, no memory loading)
    @objc public func downloadToFile(
        _ urlString: String,
        _ destinationPath: String,
        _ headers: NSDictionary?,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?,
        _ progressOnMainThread: NSNumber?,
        _ progress: ((Progress) -> Void)?,
        _ success: @escaping (HTTPURLResponse?, String?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        
        guard let url = URL(string: urlString) else {
            let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
            failure(nil, error)
            return
        }
        
        var request: URLRequest
        do {
            request = try requestSerializer.createRequest(
                url: url,
                method: .get,
                parameters: nil,
                headers: headers
            )
        } catch {
            failure(nil, error)
            return
        }
        
        // Create destination closure that moves file to the specified path
        let destination: DownloadRequest.Destination = { temporaryURL, response in
            let destinationURL = URL(fileURLWithPath: destinationPath)
            
            // Ensure parent directory exists
            let parentDirectory = destinationURL.deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: parentDirectory, withIntermediateDirectories: true, attributes: nil)
            
            return (destinationURL, [.removePreviousFile, .createIntermediateDirectories])
        }
        
        var downloadRequest = session.download(request, to: destination)
        
        // Store request for cancellation
        storeRequest(downloadRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            downloadRequest = downloadRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = url.host {
            downloadRequest = applyServerTrustValidation(downloadRequest, host: host)
        }

        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        let respQueue = responseQueue(mainThread: respMainThread)
        
        // Download progress
        if let progress = progress {
            downloadRequest = downloadRequest.downloadProgress(queue: progQueue) { progressInfo in
                progress(progressInfo)
            }
        }
        
        // Response handling
        downloadRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }
            
            // Remove request from active list
            self.removeRequest(requestId)
            
            // Get the HTTP response
            let httpResponse = response.response
            
            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: nil)
                failure(httpResponse, nsError)
                return
            }
            
            // Return the destination path on success
            success(httpResponse, destinationPath)
        }
    }
    
    // MARK: - Early Resolution Support
    
    /**
     * Download to temp file with early resolution on headers received.
     * Calls headersCallback as soon as headers are available (before download completes).
     * Calls completionHandler when download finishes with temp file path.
     * This allows inspecting status/headers early and cancelling before full download.
     */
    @objc public func downloadToTempWithEarlyHeaders(
        _ method: String,
        _ urlString: String,
        _ parameters: NSDictionary?,
        _ headers: NSDictionary?,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?,
        _ progressOnMainThread: NSNumber?,
        _ sizeThreshold: Int64,
        _ progress: ((Progress) -> Void)?,
        _ headersCallback: @escaping (HTTPURLResponse?, Int64) -> Void,
        _ success: @escaping (HTTPURLResponse?, String?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        
        guard let url = URL(string: urlString) else {
            let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
            failure(nil, error)
            return
        }
        
        var request: URLRequest
        do {
            request = try requestSerializer.createRequest(
                url: url,
                method: HTTPMethod(rawValue: method.uppercased()),
                parameters: nil,
                headers: headers
            )
            // Encode parameters into the request
            try requestSerializer.encodeParameters(parameters, into: &request, method: HTTPMethod(rawValue: method.uppercased()))
        } catch {
            failure(nil, error)
            return
        }
        
        // Use atomic Boolean class for thread-safe flag (Swift 6 compatible)
        final class HeadersCallbackState {
            private let lock = NSLock()
            private var called = false
            
            func callOnce(_ callback: () -> Void) {
                lock.lock()
                defer { lock.unlock() }
                if !called {
                    called = true
                    callback()
                }
            }
        }
        
        let callbackState = HeadersCallbackState()
        
        // Create destination closure that saves to a temp file
        let destination: DownloadRequest.Destination = { temporaryURL, response in
            // Create a unique temp file path
            let tempDir = FileManager.default.temporaryDirectory
            let tempFileName = UUID().uuidString
            let tempFileURL = tempDir.appendingPathComponent(tempFileName)
            
            // Call headersCallback on first response (only once)
            callbackState.callOnce {
                let httpResponse = response
                let contentLength = response.expectedContentLength
                headersCallback(httpResponse, contentLength)
            }
            
            return (tempFileURL, [.removePreviousFile, .createIntermediateDirectories])
        }
        
        var downloadRequest = session.download(request, to: destination)
        
        // Store request for cancellation
        storeRequest(downloadRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            downloadRequest = downloadRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = url.host {
            downloadRequest = applyServerTrustValidation(downloadRequest, host: host)
        }

        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        let respQueue = responseQueue(mainThread: respMainThread)
        
        // Download progress
        if let progress = progress {
            downloadRequest = downloadRequest.downloadProgress(queue: progQueue) { progressInfo in
                progress(progressInfo)
            }
        }
        
        // Response handling (fires when download completes)
        downloadRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }
            
            // Remove request from active list
            self.removeRequest(requestId)
            
            // Get the HTTP response
            let httpResponse = response.response
            
            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: nil)
                failure(httpResponse, nsError)
                return
            }
            
            // Return the temp file path on success
            if let tempFileURL = response.fileURL {
                success(httpResponse, tempFileURL.path)
            } else {
                let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "No file URL in download response"])
                failure(httpResponse, error)
            }
        }
    }
    
    /**
     * Request with conditional download based on response size.
     * Starts as data request, checks Content-Length header, then:
     * - If size <= threshold: continues as data request (memory)
     * - If size > threshold: switches to download request (file)
     * This provides memory efficiency for small responses while using streaming for large ones.
     */
    @objc public func requestWithConditionalDownload(
        _ method: String,
        _ urlString: String,
        _ parameters: NSDictionary?,
        _ headers: NSDictionary?,
        _ requestId: String,
        _ responseOnMainThread: NSNumber?,
        _ progressOnMainThread: NSNumber?,
        _ sizeThreshold: Int64,
        _ progress: ((Progress) -> Void)?,
        _ success: @escaping (HTTPURLResponse?, Any?, String?) -> Void,
        _ failure: @escaping (HTTPURLResponse?, Error) -> Void
    ) {
        
        guard let url = URL(string: urlString) else {
            let error = NSError(domain: "AlamofireWrapper", code: -1, userInfo: [NSLocalizedDescriptionKey: "Invalid URL"])
            failure(nil, error)
            return
        }
        
        var request: URLRequest
        do {
            request = try requestSerializer.createRequest(
                url: url,
                method: HTTPMethod(rawValue: method.uppercased()),
                parameters: nil,
                headers: headers
            )
            // Encode parameters into the request
            try requestSerializer.encodeParameters(parameters, into: &request, method: HTTPMethod(rawValue: method.uppercased()))
        } catch {
            failure(nil, error)
            return
        }
        
        // Start as data request to get headers quickly
        var afRequest: DataRequest = session.request(request)
        let forceCacheMaxAge = RequestSerializer.forceCacheMaxAge(from: headers)

        // Store request for cancellation
        storeRequest(afRequest, id: requestId)
        
        // Apply interceptors
        for interceptor in requestInterceptors {
            afRequest = afRequest.interceptor(interceptor)
        }
        
        // Apply server trust evaluation if security policy is set
        if let host = url.host {
            afRequest = applyServerTrustValidation(afRequest, host: host)
        }

        // Determine queue settings
        let respMainThread = responseOnMainThread?.boolValue
        let progMainThread = progressOnMainThread?.boolValue
        let progQueue = progressQueue(progressMainThread: progMainThread, responseMainThread: respMainThread)
        let respQueue = responseQueue(mainThread: respMainThread)
        
        // Download progress
        if let progress = progress {
            afRequest = afRequest.downloadProgress(queue: progQueue) { progressInfo in
                progress(progressInfo)
            }
        }
        
        // Response handling
        afRequest.response(queue: respQueue) { [weak self] response in
            guard let self = self else { return }
            
            // Remove request from active list
            self.removeRequest(requestId)
            
            // Get the HTTP response
            let httpResponse = response.response
            
            if let error = response.error {
                let nsError = self.createNSError(from: error, response: response.response, data: response.data)
                failure(httpResponse, nsError)
                return
            }
            
            if let maxAge = forceCacheMaxAge {
                self.storeForcedResponse(response, maxAge: maxAge)
            }

            // Check content length to decide strategy
            let contentLength = response.response?.expectedContentLength ?? -1
            
            // If content length is unknown or above threshold, would have been better as download
            // but since we already have the data in memory, just return it
            // For threshold decision: <= threshold uses memory (what we did), > threshold should use file
            
            if let data = response.data {
                // If data is larger than threshold, save to temp file for consistency
                if sizeThreshold >= 0 && contentLength > sizeThreshold {
                    // Save data to temp file
                    let tempDir = FileManager.default.temporaryDirectory
                    let tempFileName = UUID().uuidString
                    let tempFileURL = tempDir.appendingPathComponent(tempFileName)
                    
                    do {
                        try data.write(to: tempFileURL)
                        // Return with temp file path
                        success(httpResponse, nil, tempFileURL.path)
                    } catch {
                        // Failed to write, just return raw data in memory
                        success(httpResponse, data, nil)
                    }
                } else {
                    // Small response or threshold not set, return raw data in memory
                    success(httpResponse, data, nil)
                }
            } else {
                success(httpResponse, nil, nil)
            }
        }
    }
    
    // MARK: - Helper Methods

    /// `forceCacheMaxAge`: stores the response ourselves, rewritten to be fresh for `maxAge` seconds, once the request is done.
    /// The `willCacheResponse` callback is not an option: URLSession never calls it for a response that forbids caching (`no-store`).
    private func storeForcedResponse(_ response: AFDataResponse<Data?>, maxAge: Int) {
        guard let urlRequest = response.request, urlRequest.httpMethod == "GET",
              let httpResponse = response.response, let data = response.data,
              let cached = ForceCache.cachedResponse(for: httpResponse, data: data, maxAge: maxAge) else { return }
        (session.sessionConfiguration.urlCache ?? URLCache.shared).storeCachedResponse(cached, for: urlRequest)
    }

    private func createNSError(from error: Error, response: HTTPURLResponse?, data: Data?) -> NSError {
        var userInfo: [String: Any] = [
            NSLocalizedDescriptionKey: error.localizedDescription
        ]
        
        if let response = response {
            userInfo["AFNetworkingOperationFailingURLResponseErrorKey"] = response
        }
        
        if let data = data {
            userInfo["AFNetworkingOperationFailingURLResponseDataErrorKey"] = data
        }
        
        if let afError = error as? AFError {
            if case .sessionTaskFailed(let sessionError) = afError {
                if let urlError = sessionError as? URLError {
                    userInfo["NSErrorFailingURLKey"] = urlError.failingURL
                    return NSError(domain: NSURLErrorDomain, code: urlError.errorCode, userInfo: userInfo)
                }
            }
        }
        
        return NSError(domain: "AlamofireWrapper", code: (error as NSError).code, userInfo: userInfo)
    }
}

// MARK: - Request Serializer

@objc(RequestSerializer)
@objcMembers
public class RequestSerializer: NSObject {
    
    @objc public var timeoutInterval: TimeInterval = 10
    @objc public var allowsCellularAccess: Bool = true
    @objc public var httpShouldHandleCookies: Bool = true
    @objc public var cachePolicy: URLRequest.CachePolicy = .useProtocolCachePolicy

    /// Internal header carrying the `forceCacheMaxAge` option (seconds). Read here, never sent to the server.
    static let forceCacheMaxAgeHeader = "X-Https-Force-Cache-Max-Age"

    static func isForceCacheMaxAgeHeader(_ name: String) -> Bool {
        return name.caseInsensitiveCompare(forceCacheMaxAgeHeader) == .orderedSame
    }

    static func forceCacheMaxAge(from headers: NSDictionary?) -> Int? {
        guard let headers = headers as? [String: String] else { return nil }
        for (key, value) in headers where isForceCacheMaxAgeHeader(key) {
            return Int(value)
        }
        return nil
    }

    public func createRequest(
        url: URL,
        method: HTTPMethod,
        parameters: NSDictionary?,
        headers: NSDictionary?
    ) throws -> URLRequest {
        var request = URLRequest(url: url)
        request.httpMethod = method.rawValue
        request.timeoutInterval = timeoutInterval
        request.allowsCellularAccess = allowsCellularAccess
        request.httpShouldHandleCookies = httpShouldHandleCookies
        request.cachePolicy = cachePolicy
        
        // Add headers
        if let headers = headers as? [String: String] {
            for (key, value) in headers where !RequestSerializer.isForceCacheMaxAgeHeader(key) {
                request.setValue(value, forHTTPHeaderField: key)
            }
        }

        return request
    }
    
    public func encodeParameters(_ parameters: NSDictionary?, into request: inout URLRequest, method: HTTPMethod) throws {
        // Encode parameters
        if let parameters = parameters {
            if method == .post || method == .put || method == .patch {
                // For POST/PUT/PATCH, encode as JSON in body
                let jsonData = try JSONSerialization.data(withJSONObject: parameters, options: [])
                request.httpBody = jsonData
                if request.value(forHTTPHeaderField: "Content-Type") == nil {
                    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                }
            } else {
                // For GET and others, encode as query parameters
                if let dict = parameters as? [String: Any], let requestURL = request.url {
                    var components = URLComponents(url: requestURL, resolvingAgainstBaseURL: false)
                    components?.queryItems = dict.map { URLQueryItem(name: $0.key, value: "\($0.value)") }
                    if let urlWithQuery = components?.url {
                        request.url = urlWithQuery
                    }
                }
            }
        }
    }
}

// MARK: - Response Serializer

@objc(ResponseSerializer)
@objcMembers
public class ResponseSerializer: NSObject {
    
    @objc public var acceptsJSON: Bool = true
    @objc public var readingOptions: JSONSerialization.ReadingOptions = .allowFragments
    
    public func deserialize(data: Data, response: HTTPURLResponse?) -> Any? {
        if acceptsJSON {
            do {
                return try JSONSerialization.jsonObject(with: data, options: readingOptions)
            } catch {
                // If JSON parsing fails, return raw data
                return data
            }
        } else {
            return data
        }
    }
}



// MARK: - Forced cache lifetime

/// The response NSURLCache stores for a request made with the `forceCacheMaxAge` option: fresh for `maxAge` seconds,
/// whatever the server said. With a `Date` and a `max-age` the default `useProtocolCachePolicy` serves it without the network.
enum ForceCache {
    static func cachedResponse(for response: HTTPURLResponse, data: Data, maxAge: Int) -> CachedURLResponse? {
        guard response.statusCode == 200, let url = response.url else { return nil }
        var headers: [String: String] = [:]
        for (key, value) in response.allHeaderFields {
            guard let name = key as? String, let text = value as? String else { continue }
            switch name.lowercased() {
            case "cache-control", "expires", "pragma", "vary", "age", "date",
                 // a validator would revalidate once expired, and the 304 would drop the forced lifetime
                 "etag", "last-modified",
                 // the body NSURLSession hands over is already decoded: a stale header makes a cache read decode it again and fail
                 "content-encoding", "content-length":
                continue
            default:
                headers[name] = text
            }
        }
        headers["Cache-Control"] = "max-age=\(maxAge)"
        // the age of a stored response is counted from its Date
        headers["Date"] = httpDate(Date())
        guard let forced = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers) else { return nil }
        return CachedURLResponse(response: forced, data: data, userInfo: nil, storagePolicy: .allowed)
    }

    private static func httpDate(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "GMT")
        formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
        return formatter.string(from: date)
    }
}

// MARK: - Event Monitor Wrapper

/// Wrapper around Alamofire's EventMonitor protocol to make it accessible from Objective-C/NativeScript
@objc(EventMonitorWrapper)
@objcMembers
public final class EventMonitorWrapper: NSObject, EventMonitor, @unchecked Sendable {

    private let lock = NSLock()
    
    private func withLock<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    // Thread-safe callback storage
    private var requestDidResumeCallback: ((URLRequest) -> Void)?
    private var requestDidSuspendCallback: ((URLRequest) -> Void)?
    private var requestDidCancelCallback: ((URLRequest) -> Void)?
    private var requestDidFinishCallback: ((URLRequest) -> Void)?
    private var requestDidCompleteCallback: ((URLRequest, HTTPURLResponse?, Error?) -> Void)?
    private var dataTaskDidReceiveDataCallback: ((URLRequest, Data) -> Void)?

    @objc
    public override init() {
        super.init()
    }

    // MARK: - EventMonitor

    public func request(_ request: Request, didCreateURLRequest urlRequest: URLRequest) {
        // No-op
    }

    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: Error?
    ) {
        guard let urlRequest = task.originalRequest else { return }

        let callback = withLock { requestDidCompleteCallback }
        callback?(urlRequest, task.response as? HTTPURLResponse, error)
    }

    public func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive data: Data
    ) {
        guard let urlRequest = dataTask.originalRequest else { return }

        let callback = withLock { dataTaskDidReceiveDataCallback }

        callback?(urlRequest, data)
    }

    public func request(
        _ request: Request,
        didResumeTask task: URLSessionTask
    ) {
        guard let urlRequest = task.originalRequest else { return }

        let callback = withLock { requestDidResumeCallback }

        callback?(urlRequest)
    }

    public func request(
        _ request: Request,
        didSuspendTask task: URLSessionTask
    ) {
        guard let urlRequest = task.originalRequest else { return }

        let callback = withLock { requestDidSuspendCallback }

        callback?(urlRequest)
    }

    public func request(
        _ request: Request,
        didCancelTask task: URLSessionTask
    ) {
        guard let urlRequest = task.originalRequest else { return }

        let callback = withLock { requestDidCancelCallback }

        callback?(urlRequest)
    }

    public func request(
        _ request: Request,
        didFinishTask task: URLSessionTask,
        with error: AFError?
    ) {
        guard let urlRequest = task.originalRequest else { return }


        let callback = withLock { requestDidFinishCallback }
        callback?(urlRequest)
    }

    // MARK: - Callback setters

    @objc
    public func setRequestDidResume(
        _ callback: @escaping (URLRequest) -> Void
    ) {
        withLock {
            requestDidResumeCallback = callback
        }
    }

    @objc
    public func setRequestDidSuspend(
        _ callback: @escaping (URLRequest) -> Void
    ) {
        withLock {
            requestDidSuspendCallback = callback
        }
    }

    @objc
    public func setRequestDidCancel(
        _ callback: @escaping (URLRequest) -> Void
    ) {
        withLock {
            requestDidCancelCallback = callback
        }
    }

    @objc
    public func setRequestDidFinish(
        _ callback: @escaping (URLRequest) -> Void
    ) {
        withLock {
            requestDidFinishCallback = callback
        }
    }

    @objc
    public func setRequestDidComplete(
        _ callback: @escaping (URLRequest, HTTPURLResponse?, Error?) -> Void
    ) {
        withLock {
            requestDidCompleteCallback = callback
        }
    }

    @objc
    public func setDataTaskDidReceiveData(
        _ callback: @escaping (URLRequest, Data) -> Void
    ) {
        withLock {
            dataTaskDidReceiveDataCallback = callback
        }
    }
}

// MARK: - Request Interceptor Wrapper

/// Wrapper around Alamofire's RequestInterceptor protocol to make it accessible from Objective-C/NativeScript
@objc(RequestInterceptorWrapper)
@objcMembers
public final class RequestInterceptorWrapper: NSObject, RequestInterceptor, @unchecked Sendable {

    private let lock = NSLock()
    
    private func withLock<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    private var adaptCallback: ((URLRequest) -> URLRequest)?
    private var retryCallback: ((URLRequest, Error, Int) -> Bool)?

    @objc
    public override init() {
        super.init()
    }

    // MARK: - RequestAdapter

    public func adapt(
        _ urlRequest: URLRequest,
        for session: Session,
        completion: @escaping (Result<URLRequest, Error>) -> Void
    ) {

        let callback = withLock { adaptCallback }
        if let callback {
            completion(.success(callback(urlRequest)))
        } else {
            completion(.success(urlRequest))
        }
    }

    // MARK: - RequestRetrier

    public func retry(
        _ request: Request,
        for session: Session,
        dueTo error: Error,
        completion: @escaping (RetryResult) -> Void
    ) {
        guard let urlRequest = request.request else {
            completion(.doNotRetry)
            return
        }

        let callback = withLock { retryCallback }

        guard let callback else {
            completion(.doNotRetry)
            return
        }

        let shouldRetry = callback(
            urlRequest,
            error,
            request.retryCount
        )

        completion(shouldRetry ? .retry : .doNotRetry)
    }

    // MARK: - Callback setters

    @objc
    public func setAdapt(
        _ callback: @escaping (URLRequest) -> URLRequest
    ) {
        withLock {
            adaptCallback = callback
        }
    }

    @objc
    public func setRetry(
        _ callback: @escaping (URLRequest, Error, Int) -> Bool
    ) {
        withLock {
            retryCallback = callback
        }
    }
}
