module geometry
  implicit none
  real(8), parameter :: pi = 3.14159265358979d0
contains
  pure real(8) function area(r)
    real(8), intent(in) :: r
    area = pi * r * r
  end function
end module
