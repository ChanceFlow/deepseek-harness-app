require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'DshHostCore'
  s.version        = package['version']
  s.summary        = 'DSH mobile local native host capabilities'
  s.description    = package['description']
  s.license        = package['license']
  s.author         = 'DSH'
  s.homepage       = 'https://github.com/ChanceFlow/deepseek-harness-app'
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/ChanceFlow/deepseek-harness-app.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
