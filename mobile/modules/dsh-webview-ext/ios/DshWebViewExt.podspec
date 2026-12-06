Pod::Spec.new do |s|
  s.name           = 'DshWebViewExt'
  s.version        = '1.0.0'
  s.summary        = 'WebView policy extensions for the DSH mobile shell.'
  s.description    = 'Per-host certificate trust, serialized camera/microphone permissions with the permanent-denial outcome, and cookie-aware downloads for the DSH WebView shell.'
  s.author         = ''
  s.homepage       = 'https://github.com/ChanceFlow/deepseek-harness-app'
  s.platforms      = {
    :ios => '16.4',
    :tvos => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
