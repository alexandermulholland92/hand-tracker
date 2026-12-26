// neckband_lens.c — NeckbandLens.java's other half: the Pro Neckband's own camera through Android's native camera (the
// NDK's camera2, public since Android 7), which asks Android's camera service itself. One opening at a time, all of it from
// NeckbandCamera's one thread; only what Android says of it later (taken away, an error) comes on a thread of Android's.
// Built for each kind of chip by scripts/build-neckband-lens.js.
#include <android/native_window_jni.h>
#include <camera/NdkCameraManager.h>
#include <jni.h>
#include <stdatomic.h>
#include <stdint.h>
#include <string.h>

#define JAVA(type, name) JNIEXPORT type JNICALL Java_com_handtracker_app_NeckbandLens_##name
#define YUV_420_888 0x23 // (ImageFormat's)

static struct {
    ACameraManager *manager;
    ACameraDevice *device;
    ANativeWindow *window;
    ACaptureSessionOutputContainer *outputs;
    ACaptureSessionOutput *output;
    ACameraOutputTarget *target;
    ACaptureRequest *request;
    ACameraCaptureSession *session;
} it;
static atomic_intptr_t nth; // (which opening this is: what's said of an earlier one is of no use)
static atomic_int said;     // 0: nothing since it was opened; -1: taken away; else Android's error

static void gone(void *which, ACameraDevice *device) {
    (void) device;
    if ((intptr_t) which == nth) said = -1;
}

static void wrong(void *which, ACameraDevice *device, int error) {
    (void) device;
    if ((intptr_t) which == nth) said = error;
}

static void nothing(void *which, ACameraCaptureSession *session) {
    (void) which, (void) session;
}

static jintArray ints(JNIEnv *env, const jint *from, jsize count) {
    jintArray to = (*env)->NewIntArray(env, count);
    if (to) (*env)->SetIntArrayRegion(env, to, 0, count, from);
    return to;
}

// { its sizes, a width and a height in turn }, { its pictures a second, from and to in turn }; null: no such camera.
JAVA(jobjectArray, about)(JNIEnv *env, jclass type, jstring number) {
    (void) type;
    jobjectArray all = NULL;
    ACameraMetadata *about = NULL;
    ACameraManager *manager = ACameraManager_create();
    const char *id = (*env)->GetStringUTFChars(env, number, NULL);
    if (id && ACameraManager_getCameraCharacteristics(manager, id, &about) == ACAMERA_OK) {
        ACameraMetadata_const_entry sizes = {0}, speeds = {0};
        jint found[256];
        jsize n = 0;
        ACameraMetadata_getConstEntry(about, ACAMERA_SCALER_AVAILABLE_STREAM_CONFIGURATIONS, &sizes);
        ACameraMetadata_getConstEntry(about, ACAMERA_CONTROL_AE_AVAILABLE_TARGET_FPS_RANGES, &speeds);
        // (each one: its kind of picture, its width, its height, whether it's taken in rather than given)
        for (uint32_t i = 0; i + 3 < sizes.count && n + 1 < 256; i += 4) {
            if (sizes.data.i32[i] != YUV_420_888 || sizes.data.i32[i + 3]) continue;
            found[n++] = sizes.data.i32[i + 1];
            found[n++] = sizes.data.i32[i + 2];
        }
        all = (*env)->NewObjectArray(env, 2, (*env)->FindClass(env, "[I"), NULL);
        if (all) {
            (*env)->SetObjectArrayElement(env, all, 0, ints(env, found, n));
            (*env)->SetObjectArrayElement(env, all, 1, ints(env, speeds.data.i32, (jsize) speeds.count));
        }
    }
    if (about) ACameraMetadata_free(about);
    if (id) (*env)->ReleaseStringUTFChars(env, number, id);
    ACameraManager_delete(manager);
    return all;
}

JAVA(void, close)(JNIEnv *env, jclass type) {
    (void) env, (void) type;
    nth++;
    if (it.session) ACameraCaptureSession_close(it.session);
    if (it.device) ACameraDevice_close(it.device);
    if (it.request) ACaptureRequest_free(it.request);
    if (it.target) ACameraOutputTarget_free(it.target);
    if (it.outputs) ACaptureSessionOutputContainer_free(it.outputs);
    if (it.output) ACaptureSessionOutput_free(it.output);
    if (it.window) ANativeWindow_release(it.window);
    if (it.manager) ACameraManager_delete(it.manager);
    memset(&it, 0, sizeof it);
}

// -> 0, or why not (a camera_status_t)
JAVA(jint, open)(JNIEnv *env, jclass type, jstring number) {
    Java_com_handtracker_app_NeckbandLens_close(env, type);
    const char *id = (*env)->GetStringUTFChars(env, number, NULL);
    if (!id) return ACAMERA_ERROR_NOT_ENOUGH_MEMORY;
    said = 0;
    ACameraDevice_StateCallbacks heard = {.context = (void *) nth, .onDisconnected = gone, .onError = wrong};
    it.manager = ACameraManager_create();
    camera_status_t status = ACameraManager_openCamera(it.manager, id, &heard, &it.device);
    (*env)->ReleaseStringUTFChars(env, number, id);
    if (status != ACAMERA_OK) {
        it.device = NULL;
        Java_com_handtracker_app_NeckbandLens_close(env, type);
    }
    return status;
}

// Its pictures into that surface, or, already filming (null), another speed. -> 0, or why not
JAVA(jint, film)(JNIEnv *env, jclass type, jobject into, jint from, jint to) {
    (void) type;
    camera_status_t status = ACAMERA_OK;
    if (into) {
        ACameraCaptureSession_stateCallbacks heard = {.onClosed = nothing, .onReady = nothing, .onActive = nothing};
        it.window = ANativeWindow_fromSurface(env, into);
        if (!it.window) return ACAMERA_ERROR_INVALID_PARAMETER;
        if ((status = ACaptureSessionOutputContainer_create(&it.outputs)) || (status = ACaptureSessionOutput_create(it.window, &it.output))
            || (status = ACaptureSessionOutputContainer_add(it.outputs, it.output)) || (status = ACameraOutputTarget_create(it.window, &it.target))
            || (status = ACameraDevice_createCaptureRequest(it.device, TEMPLATE_PREVIEW, &it.request))
            || (status = ACaptureRequest_addTarget(it.request, it.target))
            || (status = ACameraDevice_createCaptureSession(it.device, it.outputs, &heard, &it.session)))
            return status;
    }
    if (!it.session) return ACAMERA_ERROR_SESSION_CLOSED;
    const int32_t speed[2] = {from, to};
    if (to) ACaptureRequest_setEntry_i32(it.request, ACAMERA_CONTROL_AE_TARGET_FPS_RANGE, 2, speed);
    return ACameraCaptureSession_setRepeatingRequest(it.session, NULL, 1, &it.request, NULL);
}

JAVA(jint, state)(JNIEnv *env, jclass type) {
    (void) env, (void) type;
    return said;
}
