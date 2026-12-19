cmake_minimum_required(VERSION 3.18)
project(hgpvision)

find_package(OpenCV REQUIRED COMPONENTS OpenCV::opencv_java4)

add_library(hgpvision SHARED hgpvision.cpp)
target_compile_features(hgpvision PRIVATE cxx_std_17)
target_link_libraries(hgpvision
  OpenCV::opencv_java4
  android
  log)
