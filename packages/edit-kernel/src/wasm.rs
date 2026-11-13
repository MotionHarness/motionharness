//! Small UTF-8 JSON ABI. Allocations are boxed byte slices owned by one side at a time.
#[link(wasm_import_module = "mh")]
extern "C" {
    fn next_id(instance: u32) -> u64;
    fn clock_ms() -> f64;
    fn panic_message(pointer: *const u8, length: usize);
}

pub fn new_id(instance: bool) -> String {
    let packed = unsafe { next_id(instance as u32) };
    let pointer = packed as u32 as *mut u8;
    let length = (packed >> 32) as usize;
    let bytes = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(pointer, length)) };
    String::from_utf8(bytes.into_vec()).expect("UTF-8 instance identity")
}
pub fn now() -> u64 {
    unsafe { clock_ms() as u64 }
}

#[no_mangle]
pub extern "C" fn mh_alloc(length: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; length].into_boxed_slice()) as *mut u8
}

/// The caller returns exactly the pointer/length received from alloc or call.
#[no_mangle]
pub unsafe extern "C" fn mh_free(pointer: *mut u8, length: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
        pointer, length,
    )));
}

#[no_mangle]
pub unsafe extern "C" fn mh_call(pointer: *const u8, length: usize) -> u64 {
    static HOOK: std::sync::Once = std::sync::Once::new();
    HOOK.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            let message = info.to_string();
            unsafe {
                panic_message(message.as_ptr(), message.len());
            }
        }))
    });
    let response =
        crate::api::response(std::slice::from_raw_parts(pointer, length)).into_boxed_slice();
    let length = response.len() as u64;
    let pointer = Box::into_raw(response) as *mut u8 as u32 as u64;
    (length << 32) | pointer
}
