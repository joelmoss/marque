#!/bin/sh
# Fetches the C libraries the desktop game links with into app/vendor/, checking each download.
# macOS and Windows get SDL3's own builds. Linux has none, so SDL3 is compiled there (needs CMake).
set -eu
cd "$(dirname "$0")/.."
WGPU=v29.0.1.1
SDL=3.4.22
ACCESS=0.24.0
into=$PWD/app/vendor
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
rm -rf "$into"
mkdir -p "$into/lib" "$into/include/webgpu" "$into/include/SDL3"

sum() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1; }
get() { # url, sha256, file
  curl -fsSL --retry 3 -o "$work/$3" "$1"
  [ "$(sum "$work/$3")" = "$2" ] || { echo "$3 is not the file it should be" >&2; exit 1; }
}
unpack() { # zip, folder
  mkdir -p "$2"
  case "$(uname -s)" in
    # Git Bash may lack unzip, but Windows has its own tar, which reads zip files.
    MINGW*|MSYS*) "$(cygpath -u "$SYSTEMROOT")/System32/tar.exe" -xf "$1" -C "$2" ;;
    *) unzip -qo "$1" -d "$2" ;;
  esac
}
wgpu() { # name, sha256
  get "https://github.com/gfx-rs/wgpu-native/releases/download/$WGPU/wgpu-$1-release.zip" "$2" wgpu.zip
  unpack "$work/wgpu.zip" "$work/wgpu"
  cp "$work"/wgpu/include/webgpu/*.h "$into/include/webgpu/"
}
sdl() { get "https://github.com/libsdl-org/SDL/releases/download/release-$SDL/$1" "$2" "$1"; }

get "https://github.com/AccessKit/accesskit-c/releases/download/$ACCESS/accesskit-c-$ACCESS.zip" 648da01c966ad94aef91d15b3af3ffb1f988c137368608b441e3ca4e949cc186 access.zip
unpack "$work/access.zip" "$work"
access=$work/accesskit-c-$ACCESS
[ "$(uname -sm)" = "Linux aarch64" ] || cp "$access/include/accesskit.h" "$into/include/"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    wgpu macos-aarch64 a5797a37b1adf720bcd5dcffb291edbbd5b7b14be0a3874c28e6393a655a7a3e
    cp "$work/wgpu/lib/libwgpu_native.a" "$into/lib/"
    sdl "SDL3-$SDL.dmg" 9f5e89a9280b25ed82fc74f647d56fc75e5aac10da3e79851db43c9725365231
    mkdir "$work/dmg"
    hdiutil attach -nobrowse -readonly -quiet -mountpoint "$work/dmg" "$work/SDL3-$SDL.dmg"
    from=$work/dmg/SDL3.xcframework/macos-arm64_x86_64/SDL3.framework/Versions/A
    cp "$from"/Headers/*.h "$into/include/SDL3/"
    cp "$access/lib/macos/arm64/shared/libaccesskit.dylib" "$into/lib/"
    lipo -thin arm64 "$from/SDL3" -output "$into/lib/libSDL3.dylib"
    hdiutil detach -quiet "$work/dmg"
    for l in SDL3 accesskit; do
      chmod u+w "$into/lib/lib$l.dylib"
      install_name_tool -id "@rpath/lib$l.dylib" "$into/lib/lib$l.dylib" 2>/dev/null
      codesign --force --sign - "$into/lib/lib$l.dylib" 2>/dev/null
    done
    ;;
  Linux-*)
    case "$(uname -m)" in
      x86_64) wgpu linux-x86_64 95a4d90c071005a98d03eab348beaa6b07e16eb00d1dcdb9f8348f75eb97ec5a ;;
      aarch64) wgpu linux-aarch64 015fcdf1dbae82e614a783cc38017e5399ae0927a889fe9b69c9b664bc61b47a ;;
      *) echo "Marque has not been set up for $(uname -m)" >&2; exit 1 ;;
    esac
    cp "$work/wgpu/lib/libwgpu_native.a" "$into/lib/"
    # AccessKit has no build for 64-bit ARM. Without its header, reader.c does nothing there.
    if [ "$(uname -m)" = x86_64 ]; then
      # Both it and wgpu-native carry Rust's runtime, so keep all but its own functions to itself.
      # LLVM's linker also needs the parts it would share with others merged in.
      ld -r --force-group-allocation --whole-archive "$access/lib/linux/x86_64/static/libaccesskit.a" -o "$work/accesskit.o"
      objcopy --wildcard --keep-global-symbol='accesskit_*' "$work/accesskit.o"
      ar rcs "$into/lib/libaccesskit.a" "$work/accesskit.o"
    else
      ar rcs "$into/lib/libaccesskit.a"
    fi
    sdl "SDL3-$SDL.tar.gz" 60311d7eb782ba4db8dcf29c01c25e04071973a464a31dd96016dcdbe3ec9427
    tar -xzf "$work/SDL3-$SDL.tar.gz" -C "$work"
    cmake -S "$work/SDL3-$SDL" -B "$work/sdl" -DCMAKE_BUILD_TYPE=Release -DSDL_SHARED=OFF -DSDL_STATIC=ON -DSDL_TESTS=OFF -DCMAKE_INSTALL_PREFIX="$work/out" -DCMAKE_INSTALL_LIBDIR=lib
    cmake --build "$work/sdl" --parallel
    cmake --install "$work/sdl"
    cp "$work"/out/include/SDL3/*.h "$into/include/SDL3/"
    # Static, because Blood cannot tell a Linux program to look for libraries beside itself.
    cp "$work"/out/lib/libSDL3.a "$into/lib/"
    ;;
  MINGW*-x86_64|MSYS*-x86_64)
    wgpu windows-x86_64-msvc 7e67d7445c42aeb85e30f88930fd8d7d83ee769e3390aeb1ada75ebf3cf78132
    cp "$work/wgpu/lib/wgpu_native.dll" "$into/lib/"
    cp "$access/lib/windows/x86_64/msvc/shared/accesskit.dll" "$access/lib/windows/x86_64/msvc/shared/accesskit.lib" "$into/lib/"
    cp "$work/wgpu/lib/wgpu_native.dll.lib" "$into/lib/wgpu_native.lib"
    sdl "SDL3-devel-$SDL-VC.zip" 8e2abf2c6a0d91593b1cc9af6da5368f916da7fc8defae1bb1921247ba30954b
    unpack "$work/SDL3-devel-$SDL-VC.zip" "$work"
    cp "$work/SDL3-$SDL"/include/SDL3/*.h "$into/include/SDL3/"
    cp "$work/SDL3-$SDL"/lib/x64/SDL3.dll "$work/SDL3-$SDL"/lib/x64/SDL3.lib "$into/lib/"
    ;;
  *) echo "Marque has not been set up for $(uname -s) on $(uname -m)" >&2; exit 1 ;;
esac
echo "ok: app/vendor"
