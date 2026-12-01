# Welcome to your Expo app 👋

This is an [Expo](https://expo.dev) project created with [`create-expo-app`](https://www.npmjs.com/package/create-expo-app).

## Get started

1. Install dependencies

   ```bash
   npm install
   ```

2. Start the app

   ```bash
   npx expo start
   ```

In the output, you'll find options to open the app in a

- [development build](https://docs.expo.dev/develop/development-builds/introduction/)
- [Android emulator](https://docs.expo.dev/workflow/android-studio-emulator/)
- [iOS simulator](https://docs.expo.dev/workflow/ios-simulator/)
- [Expo Go](https://expo.dev/go), a limited sandbox for trying out app development with Expo

You can start developing by editing the files inside the **app** directory. This project uses [file-based routing](https://docs.expo.dev/router/introduction).

## Web entry and home route

On web, `/` is the public introduction page. Its button opens `/home` for a signed-in user or `/sign-in` otherwise; direct access to app screens also requires authentication. The home screen previously used `/`, so update bookmarks and external links to `/home`. Native launches continue to use the authentication guard rather than the web introduction page.

## Push token registration

After a user signs in, the app requests notification permission on a physical device, obtains an Expo Push Token, and saves it to Supabase's `user_device_tokens` table. iOS tokens are recorded with `platform = 'ios'`.

Before testing:

1. Set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` in the app environment.
2. Apply `supabase/migrations/20261017000000_create_user_device_tokens.sql` to the Supabase project.
3. Run the app in an iOS development or production build on a physical device; remote push notifications are not supported in Expo Go for this SDK.

The app needs a signed-in Supabase user to save a token. Configure the app's push credentials in EAS if you also want to send notifications through Expo's push service.

## Get a fresh project

When you're ready, run:

```bash
npm run reset-project
```

This command will move the starter code to the **app-example** directory and create a blank **app** directory where you can start developing.

## Learn more

To learn more about developing your project with Expo, look at the following resources:

- [Expo documentation](https://docs.expo.dev/): Learn fundamentals, or go into advanced topics with our [guides](https://docs.expo.dev/guides).
- [Learn Expo tutorial](https://docs.expo.dev/tutorial/introduction/): Follow a step-by-step tutorial where you'll create a project that runs on Android, iOS, and the web.

## Join the community

Join our community of developers creating universal apps.

- [Expo on GitHub](https://github.com/expo/expo): View our open source platform and contribute.
- [Discord community](https://chat.expo.dev): Chat with Expo users and ask questions.
