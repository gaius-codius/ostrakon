# The phone app

The ostrakon app for iPhone and Android, built with [Expo](https://docs.expo.dev) SDK 58. **In development:** so far it pairs with your hub, shows your open notes, and opens, edits, archives, moves, copies, searches and saves them and marks them sent, also offline. The web app the hub serves ([`docs/phone.md`](../docs/phone.md)) is the one to use.

## Run it on your phone

```sh
cd phone
bun install
bunx expo login
bun run start
```

Then scan the code it prints with the phone's camera. You need:

- **Expo Go** from the app store, on SDK 58;
- the phone on the same network as the computer;
- on iPhone, a free Expo account, logged in both here and in Expo Go.

**It's listed in Expo Go but never finishes loading?** The phone can't reach the computer. Let your network through the firewall to port 8081, for example with ufw (use your own network's range):

```sh
sudo ufw allow from 192.168.1.0/24 to any port 8081 proto tcp
```

On iPhone, also check that Expo Go has **Local Network** on, in Settings under Privacy & Security.

## Pair it with a hub

Run `ostrakon pair` on the hub's machine and scan the code from the app's **Scan code**. A phone needs the hub's `https://` address. In development the app also takes `http://`, so an emulator can reach a test hub on the computer at `http://10.0.2.2:<port>`.

## Run it in an Android emulator

```sh
phone/dev.sh up
phone/dev.sh app
phone/dev.sh shot home
phone/dev.sh app style
phone/dev.sh down
```

`app style` opens a page with every colour, size and part. `phone/dev.sh` on its own lists the rest. It runs without a window, on Linux with KVM. Set up once:

1. Java 17: `mise install java@temurin-17`.
2. Google's [command-line tools](https://developer.android.com/studio#command-line-tools-only), unpacked to `~/Android/Sdk/cmdline-tools/latest`.
3. `sdkmanager platform-tools emulator 'platforms;android-36' 'system-images;android-36;google_apis;x86_64'`.

## Build the app itself

A build runs without Expo Go or a computer beside it. It takes `https://` hubs only.

**For the emulator**, on this computer:

```sh
(cd phone && bun install)
phone/dev.sh up
phone/dev.sh build
```

It also needs `sdkmanager 'platforms;android-37.0' 'build-tools;36.0.0' 'build-tools;37.0.0' 'ndk;27.1.12297006' 'cmake;3.22.1'`, about 2.5 GB. This build is signed with a test key, so don't hand it out.

**For your iPhone**, on a Mac with Xcode 26.4 or later and CocoaPods:

1. Add your Apple account in Xcode's settings, under Accounts.
2. Connect the iPhone and trust the Mac. Turn on **Developer Mode** on the phone, in Settings under Privacy & Security.
3. If you're not on the team that owns the app's id, change `ios.bundleIdentifier` in `app.json` to one of your own. Don't commit that.
4. Find the phone's identifier:

```sh
xcrun devicectl list devices
```

5. Build, sign and install, with your team id and that identifier:

```sh
cd phone
bun install
CI=1 bunx expo prebuild --platform ios --clean
xcodebuild -workspace ios/Ostrakon.xcworkspace -scheme Ostrakon -configuration Release \
  -destination 'id=<identifier>' -derivedDataPath .expo/ios-build \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM=<team id>
xcrun devicectl device install app --device <identifier> .expo/ios-build/Build/Products/Release-iphoneos/Ostrakon.app
```

The first build takes about 20 minutes and uses about 5 GB. If the phone won't open the app, trust your account in Settings under General, VPN & Device Management.

- **"User interaction is not allowed"**: run it in the Mac's own Terminal, not over SSH. Signing needs your unlocked keychain.
- **"Revoke certificate"**: this Mac has lost the key for its old certificate. Make a new one in Xcode's account settings, under Manage Certificates.
- **It fails writing its compilation cache**: Xcode's saved locations point at a disk that isn't connected. Connect it, or set them back to the default.

The settings are in `app.json`. `ios/` and `android/` are made from them, so never edit those. `assets/make.sh` draws the icons.

## Before a pull request

```sh
bun run typecheck
bun run test
bun run bundle
```

- **Colours, sizes and gaps** come from `src/theme.ts`. [`docs/DESIGN.md` §10](../docs/DESIGN.md#10-the-phone-app) is the guide, and `tools/check-design.ts` holds the two together.
- **Notes and sync** are in `src/notes/` ([SPEC §9.6](../docs/SPEC.md)). Anything that decides something goes in a file the tests can run in Bun; `phone.ts` only connects it to the phone.
- **Code shared with the plugin** (merging, types, project colours) is imported from `../plugin`, never copied.
- **Library versions** are set by the Expo SDK. Change them with `bunx expo install --fix`, not one at a time.
