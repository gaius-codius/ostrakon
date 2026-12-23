// The app uses the plugin's own merge code, types and project colours, which are outside this folder.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('node:path')

const config = getDefaultConfig(__dirname)
config.watchFolders = [...config.watchFolders, path.join(__dirname, '..', 'plugin')]

module.exports = config
