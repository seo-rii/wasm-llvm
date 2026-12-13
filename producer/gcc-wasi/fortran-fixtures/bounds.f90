program bounds
  integer :: a(3), i
  read (*, *) i
  a = 0
  a(i) = 1
  print *, a
end program
