package com.aliyun.wuying.sdk.internal.business;
import com.aliyun.wuying.sdk.model.BusinessException;
import org.junit.jupiter.api.Test;
import java.net.URI;
import static org.junit.jupiter.api.Assertions.*;
class AttachmentExpiryTest {
    @Test void signedUrlDatesAreStrictAndDuplicateExpiryIsRejected() { assertEquals(2000000000000L,AttachmentService.expiry(URI.create("https://bucket/file?Expires=2000000000"))); assertThrows(BusinessException.class,() -> AttachmentService.expiry(URI.create("https://bucket/file?Expires=2000000000&Expires=1"))); assertThrows(BusinessException.class,() -> AttachmentService.expiry(URI.create("https://bucket/file?X-Amz-Date=20260230T000000Z&X-Amz-Expires=10"))); assertThrows(BusinessException.class,() -> AttachmentService.expiry(URI.create("https://bucket/file?Expires=9223372036854775807"))); }
}
