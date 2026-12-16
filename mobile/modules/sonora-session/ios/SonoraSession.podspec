Pod::Spec.new do |s|
  s.name = 'SonoraSession'
  s.version = '0.3.0'
  s.summary = 'Device-local YouTube session bridge for Sonora'
  s.description = s.summary
  s.license = { :type => 'GPL-3.0-or-later' }
  s.author = 'Sonora Contributors'
  s.homepage = 'https://github.com/sonorahq/sonora'
  s.platforms = { :ios => '16.4' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,mm,swift}'
  s.frameworks = 'WebKit', 'AVFoundation', 'Security', 'SystemConfiguration'
  s.libraries = 'c++', 'resolv'
  s.vendored_frameworks = 'SonoraCore.xcframework'
end
