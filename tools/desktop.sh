#!/bin/sh
# Builds the desktop game for the machine it runs on, ready to hand out:
# dist/Marque.app on macOS, and the folder dist/Marque on Linux and Windows.
#   tools/desktop.sh         builds
#   tools/desktop.sh test    runs the desktop tests
set -eu
cd "$(dirname "$0")/.."
PATH="$HOME/.blood/bin:$PATH"
[ -d app/vendor/lib ] || tools/vendor.sh
blood pkg fetch

if [ "${1:-}" = test ]; then
  # Tests run from Blood's cache, where the game's own libraries are not beside them.
  export DYLD_LIBRARY_PATH="$PWD/app/vendor/lib"
  PATH="$PWD/app/vendor/lib:$PATH"
  exec blood test marque.app
fi

# Handing out a build means handing these out with it.
texts="LICENSE THIRD-PARTY-NOTICES.txt web/OFL.txt"
case "$(uname -s)" in
  Darwin)
    app=dist/Marque.app/Contents
    rm -rf dist/Marque.app
    mkdir -p "$app/MacOS/lib" "$app/Resources" dist/icon.iconset
    blood build marque.app.main --release -o "$app/MacOS/marque"
    cp app/vendor/lib/*.dylib "$app/MacOS/lib/"
    cp $texts "$app/Resources/"
    cp app/Info.plist "$app/"
    for s in 16 32 128 256 512; do
      sips -z $s $s app/icon.png --out dist/icon.iconset/icon_${s}x$s.png >/dev/null
      sips -z $((s * 2)) $((s * 2)) app/icon.png --out "dist/icon.iconset/icon_${s}x$s@2x.png" >/dev/null
    done
    iconutil -c icns dist/icon.iconset -o "$app/Resources/icon.icns"
    rm -rf dist/icon.iconset
    # Signed for this machine only. Handing it out needs a Developer ID: set SIGN_AS to use one.
    codesign --force --options runtime --sign "${SIGN_AS:--}" "$app"/MacOS/lib/*.dylib
    codesign --force --options runtime --entitlements app/entitlements.plist --sign "${SIGN_AS:--}" dist/Marque.app
    ;;
  Linux)
    rm -rf dist/Marque && mkdir -p dist/Marque
    blood build marque.app.main --release -o dist/Marque/marque
    cp $texts app/icon.png dist/Marque/
    ;;
  *)
    rm -rf dist/Marque && mkdir -p dist/Marque
    blood build marque.app.main --release -o dist/Marque/marque.exe
    cp app/vendor/lib/*.dll $texts dist/Marque/
    ;;
esac
echo "ok: dist/"
