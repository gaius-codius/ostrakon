# The phone app

The ostrakon app for iPhone and Android, built with [Expo](https://docs.expo.dev) SDK 58. **In development:** so far it has the look and its parts, and the storage and sync underneath, but no screen shows your notes yet. The web app the hub serves ([`docs/phone.md`](../docs/phone.md)) is the one to use.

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

## Run it in an Android emulator

```sh
phone/dev.sh up
phone/dev.sh app
phone/dev.sh shot home
phone/dev.sh down
```

`phone/dev.sh` on its own lists the rest. It runs without a window, on Linux with KVM. Set up once:

1. Java 17: `mise install java@temurin-17`.
2. Google's [command-line tools](https://developer.android.com/studio#command-line-tools-only), unpacked to `~/Android/Sdk/cmdline-tools/latest`.
3. `sdkmanager platform-tools emulator 'platforms;android-36' 'system-images;android-36;google_apis;x86_64'`.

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
