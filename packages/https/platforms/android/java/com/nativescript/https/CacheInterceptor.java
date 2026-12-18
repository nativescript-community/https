package com.nativescript.https;
import okhttp3.Interceptor;
import okhttp3.Request;
import okhttp3.Response;
import java.io.IOException;


public class CacheInterceptor {
    /**
     * Internal request header carrying `forceCacheMaxAge` (seconds). Never sent to the server.
     */
    public static final String FORCE_MAX_AGE_HEADER = "X-Https-Force-Cache-Max-Age";

    /**
     * Legacy `forceCache`: acts on any GET carrying a `Cache-Control` request header.
     */
    public static final Interceptor INTERCEPTOR = chain -> {
        Request originalRequest = chain.request();
        String cacheControlHeader = originalRequest.header("Cache-Control");
        Response originalResponse = chain.proceed(originalRequest);

        // Only touch GET responses
        if (!"GET".equalsIgnoreCase(originalRequest.method())) {
            return originalResponse;
        }

        String respCc = originalResponse.header("Cache-Control");
        // If server didn't provide caching or forbids it, add a safe fallback
        if (cacheControlHeader != null && (respCc == null || respCc.isEmpty() || respCc.contains("no-store") || respCc.contains("no-cache"))) {
            // revalidate on network (max-age=0) but allow stale fallback if error
            // stale-if-error may not be honored by everything but OkHttp will cache, enabling our fallback
            return originalResponse.newBuilder()
                    .removeHeader("Pragma")
                    .header("Cache-Control", cacheControlHeader)
                    .build();
        }
        return originalResponse;
    };

    /**
     * Per request `forceCacheMaxAge`. Must be installed as a NETWORK interceptor: an application interceptor
     * runs after OkHttp's cache layer already stored the response, so it could not change what is stored.
     * Only requests carrying FORCE_MAX_AGE_HEADER are touched.
     */
    public static final Interceptor FORCE_MAX_AGE_INTERCEPTOR = chain -> {
        Request request = chain.request();
        String maxAge = request.header(FORCE_MAX_AGE_HEADER);
        if (maxAge == null) {
            return chain.proceed(request);
        }
        Response response = chain.proceed(request.newBuilder().removeHeader(FORCE_MAX_AGE_HEADER).build());
        // 304: OkHttp merges its headers into the stored entry, so it must not extend or kill the forced lifetime either
        if (!"GET".equalsIgnoreCase(request.method()) || (response.code() != 200 && response.code() != 304)) {
            return response;
        }
        try {
            Long.parseLong(maxAge);
        } catch (NumberFormatException e) {
            return response;
        }
        return response.newBuilder()
                .removeHeader("Pragma")
                .removeHeader("Expires")
                .removeHeader("Vary")
                .header("Cache-Control", "max-age=" + maxAge)
                .build();
    };
}
