#include <node_api.h>
#include <Security/Security.h>

// Electron's synchronous macOS safeStorage backend uses the login keychain.
// Scope the legacy file-keychain UI setting to one synchronous call. A denied
// read must still fail. The wrapper leaves access rules unchanged.
static napi_value without_prompt(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value fn, receiver, result;
  napi_valuetype type;
  if (napi_get_cb_info(env, info, &argc, &fn, &receiver, NULL) != napi_ok ||
      argc != 1 || napi_typeof(env, fn, &type) != napi_ok || type != napi_function) {
    napi_throw_type_error(env, NULL, "Expected a synchronous storage operation.");
    return NULL;
  }
  Boolean previous = false;
  if (SecKeychainGetUserInteractionAllowed(&previous) != errSecSuccess ||
      (previous && SecKeychainSetUserInteractionAllowed(false) != errSecSuccess)) {
    napi_throw_error(env, NULL, "Silent credential access is unavailable.");
    return NULL;
  }
  napi_status status = napi_call_function(env, receiver, fn, 0, NULL, &result);
  OSStatus restored = previous ? SecKeychainSetUserInteractionAllowed(true) : errSecSuccess;
  if (status == napi_pending_exception) return NULL;
  if (status != napi_ok || restored != errSecSuccess) {
    napi_throw_error(env, NULL, "Credential access failed.");
    return NULL;
  }
  return result;
}

// A profile holds a random account ID, never the refresh token. Use a separate
// login-keychain item so a locked Electron Safe Storage entry cannot interrupt
// startup. Only access this service, and only inside withoutPrompt.
static napi_value session_item(napi_env env, napi_callback_info info) {
  size_t argc = 3, idLength = 0, size = 0;
  napi_value args[3], result;
  char id[38] = {0};
  Boolean allowed = true;
  napi_valuetype type = napi_undefined;
  void *data = NULL;
  if (SecKeychainGetUserInteractionAllowed(&allowed) != errSecSuccess || allowed ||
      napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok ||
      (argc != 1 && argc != 2) ||
      napi_get_value_string_utf8(env, args[0], id, sizeof(id), &idLength) != napi_ok ||
      idLength != 36 ||
      (argc == 2 && (napi_typeof(env, args[1], &type) != napi_ok ||
       (type != napi_null && (napi_get_buffer_info(env, args[1], &data, &size) != napi_ok ||
        size == 0 || size > 4096))))) {
    napi_throw_error(env, NULL, "Invalid session operation.");
    return NULL;
  }
  static const char service[] = "site.openkey.studio.account";
  SecKeychainItemRef item = NULL;
  UInt32 length = 0;
  void *bytes = NULL;
  OSStatus status = SecKeychainFindGenericPassword(NULL, sizeof(service)-1, service,
      (UInt32)idLength, id, &length, &bytes, &item);
  napi_get_undefined(env, &result);
  if (status == errSecSuccess) {
    if (argc == 1) {
      if (length == 0 || length > 4096 ||
          napi_create_buffer_copy(env, length, bytes, NULL, &result) != napi_ok)
        status = errSecParam;
    } else if (type == napi_null) {
      status = SecKeychainItemDelete(item);
    } else {
      status = SecKeychainItemModifyAttributesAndData(item, NULL, (UInt32)size, data);
    }
  } else if (status == errSecItemNotFound) {
    status = data ? SecKeychainAddGenericPassword(NULL, sizeof(service)-1, service,
        (UInt32)idLength, id, (UInt32)size, data, NULL) : errSecSuccess;
  }
  if (bytes) SecKeychainItemFreeContent(NULL, bytes);
  if (item) CFRelease(item);
  if (status != errSecSuccess) {
    napi_throw_error(env, NULL, "OpenKey session unavailable.");
    return NULL;
  }
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "withoutPrompt", NAPI_AUTO_LENGTH, without_prompt, NULL, &fn);
  napi_set_named_property(env, exports, "withoutPrompt", fn);
  napi_create_function(env, "sessionItem", NAPI_AUTO_LENGTH, session_item, NULL, &fn);
  napi_set_named_property(env, exports, "sessionItem", fn);
  return exports;
}
