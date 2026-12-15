cmake_minimum_required(VERSION 3.24)
project(mh_cef_worker LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

if(APPLE)
  enable_language(OBJCXX)
  set(CMAKE_OBJCXX_STANDARD 20)
  set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
endif()

if(NOT DEFINED CEF_ROOT OR CEF_ROOT STREQUAL "")
  message(FATAL_ERROR "CEF_ROOT must point to an extracted CEF binary distribution")
endif()

if(NOT DEFINED CEF_WRAPPER_LIB OR CEF_WRAPPER_LIB STREQUAL "")
  message(FATAL_ERROR "CEF_WRAPPER_LIB must point to the compiled libcef_dll_wrapper archive")
endif()

set(WORKER_SOURCES
  src/ipc.cc
  src/main.cc
)

if(APPLE)
  list(APPEND WORKER_SOURCES src/mac_app.mm)
endif()

add_executable(mh-cef-worker ${WORKER_SOURCES})
target_include_directories(mh-cef-worker PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}/src" "${CEF_ROOT}")
target_compile_definitions(mh-cef-worker PRIVATE NDEBUG)

if(MSVC)
  target_compile_definitions(mh-cef-worker PRIVATE UNICODE _UNICODE NOMINMAX _CRT_SECURE_NO_WARNINGS)
  target_compile_options(mh-cef-worker PRIVATE /O2 /MT /EHsc /W3)
  target_link_libraries(mh-cef-worker PRIVATE
    "${CEF_WRAPPER_LIB}"
    "${CEF_ROOT}/Release/libcef.lib"
    user32.lib
    comctl32.lib
    shlwapi.lib
    shell32.lib
    ole32.lib
    advapi32.lib
  )
elseif(APPLE)
  target_compile_options(mh-cef-worker PRIVATE -O3 -fno-rtti -Wall -Wextra -Wno-unused-parameter)
  set_source_files_properties(src/mac_app.mm PROPERTIES COMPILE_OPTIONS "-fobjc-arc;-fno-rtti")
  target_link_libraries(mh-cef-worker PRIVATE
    "${CEF_WRAPPER_LIB}"
    "-framework Cocoa"
    "-framework Foundation"
  )
else()
  target_compile_options(mh-cef-worker PRIVATE -O3 -fno-rtti -Wall -Wextra -Wno-unused-parameter)
  target_link_libraries(mh-cef-worker PRIVATE
    "${CEF_WRAPPER_LIB}"
    "${CEF_ROOT}/Release/libcef.so"
    pthread
    dl
  )
  set_target_properties(mh-cef-worker PROPERTIES
    BUILD_RPATH "$ORIGIN"
    INSTALL_RPATH "$ORIGIN"
  )
endif()
