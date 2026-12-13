program stopcode
  integer :: n
  read (*, *) n
  write (*, '(A)', advance='no') 'value: '
  print '(I0)', n
  if (n > 2) stop 3
  print *, 'not reached'
end program
